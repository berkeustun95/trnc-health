-- ═══════════════════════════════════════════════════════════════════════════
-- ADA schema drift audit — "committed but never applied" gap detector.
-- Manual-apply workflow has no CI, so this checks the LIVE DB against every
-- object the repo migrations claim to create. Run in Supabase SQL editor
-- (Role → postgres). Scan for status <> 'OK'. The `migration` column tells you
-- which file to apply.
--
-- ▶ THE ANSWER IS THE FIRST ROW OF QUERY 1. It reads either "ALL n CHECKS PASS" or
--   "k PROBLEM(S) of n", derived from the report itself. Anything else — a count of
--   rows that changed state, a scan by eye — is not the assertion.
--
-- ▶ HOW TO RUN — the SQL editor shows only the LAST result set, so run the five
--   queries ONE AT A TIME. Each is a standalone statement under a
--   `═══ QUERY n / 5 ═══` banner: select from a banner down to the next banner
--   (or end of file) and run just that block.  1 = main report · 2 = cron ·
--   3 = RLS policy counts · 4 = storage.objects policies ·
--   5 = store-update blocking gate.
--
-- CONVENTION (keep this file the source of truth for schema drift):
--   • Every new migration MUST register the objects it creates into the relevant
--     section below (A tables · B columns · C functions · D triggers ·
--     E constraints · F indexes · G RPC grants · H behavior/version tokens ·
--     Q2 cron · Q3 policies). A migration whose objects aren't listed here is
--     invisible to the drift check.
--   • For a CREATE OR REPLACE that changes behavior without adding a new named
--     object, add an H-section token (a body/constraint substring) — existence
--     alone can't tell an old body from the new one.
--   • Every ADD COLUMN migration ends with `NOTIFY pgrst, 'reload schema';` so a
--     stale PostgREST cache can't mask a missing column as a 42703 query error.
-- ═══════════════════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════════════════
-- ═══ QUERY 1 / 5 — MAIN REPORT — run alone (select down to the QUERY 2 banner) ═══
-- ═══════════════════════════════════════════════════════════════════════════
-- tables · columns · functions · triggers · constraints · indexes · grants ·
-- behavior/version tokens · RLS-enabled. One big statement.
WITH report AS (

  -- ── A. TABLES ─────────────────────────────────────────────────────────────
  SELECT 'A-table' section, e.m migration, e.o object,
         CASE WHEN to_regclass('public.'||e.o) IS NOT NULL THEN 'OK' ELSE 'MISSING' END status
  FROM (VALUES
    -- Ask Oli chat history (20261163): registered ahead of the apply; red until it runs.
    ('20261163_oli_messages','oli_messages'),
    -- Data jobs (20261205): registry + run log; registered ahead of the apply; red until it runs.
    ('20261205_data_jobs','data_jobs'),
    ('20261205_data_jobs','data_job_runs'),
    -- Data jobs watchdog (20261211): what it saw last time. Registered ahead of the apply; red until it runs.
    ('20261211_data_jobs_watchdog','data_jobs_alert_state'),
    -- daily-health code -> label words for the Data jobs push (20261250): registered ahead of the apply; red until it runs.
    ('20261250_daily_health_checks','data_job_check_labels'),
    -- admin-push send-once ledger (20261217): registered ahead of the apply; red until it runs.
    ('20261217_admin_push_sends','admin_push_sends'),
    -- Araçlar car listings (20261165): registered ahead of the apply; red until it runs.
    ('20261165_vehicles','vehicle_sources'),
    ('20261165_vehicles','dealers'),
    ('20261165_vehicles','vehicles'),
    ('20261165_vehicles','vehicle_images'),
    -- Bandabuliya (20261183): registered ahead of the apply; red until it runs.
    ('20261183_marketplace_listings','marketplace_listings'),
    ('20261183_marketplace_listings','marketplace_photos'),
    -- Bandabuliya photo review reminder (20261196): the one-row "last sent" state. Registered ahead of the apply; red until it runs.
    ('20261196_marketplace_photo_review_reminder','marketplace_photo_reminder_state'),
    -- Ehliyet driving schools (1108): registered ahead of the apply; red until it runs.
    ('1108_driving_schools','driving_schools'),
    ('1108_driving_schools','driving_school_branches'),
    -- Yeme-Icme eatery partners (1115): registered ahead of the apply; red until it runs.
    ('1115_eatery_partners','eatery_partners'),
    ('1115_eatery_partners','eatery_menu_items'),
    ('1115_eatery_partners','eatery_photos'),
    -- WhatsApp order proof (1125): registered ahead of the apply; red until it runs.
    ('20261125_eatery_orders','eatery_orders'),
    -- Duty push run log (20261141): registered ahead of the apply; red until it runs.
    ('20261141_duty_push_runs','duty_push_runs'),
    -- Weekend digest run log (20261175): registered ahead of the apply; red until it runs.
    ('20261175_weekend_digest','weekend_digest_runs'),
    -- Partner booking requests (20261143): registered ahead of the apply; red until it runs.
    ('20261143_partner_booking_requests','partner_booking_requests'),
    -- Server-marked test orders (1132): registered ahead of the apply; red until it runs.
    ('20261132_eatery_orders_is_test','order_testers'),
    -- Per-dish options (1134): registered ahead of the apply; red until it runs.
    ('20261134_eatery_item_options','eatery_item_options'),
    -- Order status (20261193): registered ahead of the apply; red until it runs. The four private.eatery_* tables of 20261194 are in the H token.
    ('20261193_eatery_order_status','eatery_order_events'),
    -- Duyurular (1102): registered ahead of the apply; red until it runs.
    ('1102_duyurular','announcement_sources'),
    ('1102_duyurular','announcements'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','google_place_pins'),
    ('1093_checkins_google_places','google_places_usage'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','checkins'),
    ('capture_1','profiles'),('capture_1','facilities'),
    ('capture_1','reviews'),('capture_1','questions'),('capture_1','answers'),
    ('capture_1','notifications'),('capture_1','claim_requests'),
    ('capture_1','facility_change_requests'),('capture_1','duty_list'),
    ('capture_1','duty_schedule'),('capture_1','pharmacist_scores'),
    ('capture_1','quiz_submissions'),
    ('0621_provider_verification','provider_documents'),
    ('0621_provider_verification','provider_credentials'),
    ('0702_job_postings','job_postings'),
    ('0712_ugc_moderation','blocks'),('0712_ugc_moderation','content_reports'),
    ('0712_ugc_moderation','blocked_terms'),
    ('0723_insurance_companies','insurance_companies'),
    ('0725_esim_waitlist','esim_waitlist'),
    ('0812_module_waitlist','module_waitlist'),
    ('0822_places_consolidation','places'),
    ('0826_place_claims','place_claims'),
    ('0905_towing_companies','towing_companies'),
    ('0910_contact_events','contact_events'),
    ('0923_server_side_notifications','push_log'),
    ('1001_profile_completion','institutions'),
    ('1001_profile_completion','reserved_names'),
    ('0926_moderation_rejection_log','moderation_rejections'),
    ('1007_home_strip_pin','home_strip_pin'),
    ('1008_ad_banners','ad_banners'),
    ('1009_ad_position_module','ad_modules'),
    ('1017_student_tasks','student_tasks'),
    ('1017_student_tasks','student_task_i18n'),
    ('1024_student_affiliation','subjects'),
    ('1026_student_education','student_education'),
    -- Slice 6. The first tables two customers JOINTLY own. Nobody is granted INSERT,
    -- UPDATE or DELETE on any of the three — see the 1029 H-token, which is the only
    -- thing that can see that, since a missing GRANT creates no named object.
    ('1029_student_messaging','conversations'),
    ('1029_student_messaging','messages'),
    ('1029_student_messaging','conversation_attempts'),
    -- Slice 5 of social sign-in: Apple refresh tokens, service_role only. The 1044 H-tokens
    -- are what see that nobody else can touch it; a table name cannot.
    ('1044_apple_refresh_tokens','apple_refresh_tokens'),
    ('1024_student_affiliation','subject_i18n'),
    -- Visit NCY walking routes (1048). Dark until go-live: is_active DEFAULT false.
    ('1048_walking_routes','walking_routes'),
    ('1048_walking_routes','walking_route_stops'),
    -- Real walking paths per place pair (1049). ORS/OSM share-alike data, kept apart from route order.
    ('1049_walking_legs','walking_legs'),
    -- Store-update popup thresholds (1051). Public read, no client writes, hand-seeded.
    ('1051_app_versions','app_versions'),
    -- The popup's backup signal: one row per popup SHOWN. Insert-only, no client SELECT.
    ('1051_app_versions','app_update_events'),
    -- Route medals (1056). Owner-only read; written only by award_route_medal().
    ('1056_route_medals','route_medals'),
    -- KITOB hotels (1059). Dark until go-live: is_active DEFAULT false; service_role writes only.
    ('1059_hotels','hotels'),
    -- Live Scores (1070). Public read; sync = service_role; manual KTFF rows by score editors.
    ('1070_live_scores','leagues'),
    ('1070_live_scores','teams'),
    ('1070_live_scores','matches'),
    ('1070_live_scores','match_events'),
    ('1070_live_scores','f1_races'),
    ('1070_live_scores','f1_results'),
    ('1070_live_scores','f1_standings'),
    ('1070_live_scores','api_quota_log'),
    ('1070_live_scores','api_request_log'),
    ('1070_live_scores','live_sync_state'),
    ('1070_live_scores','live_score_editors'),
    -- referenced by capture_2 constraints; created in earlier/other migrations:
    ('pre-repo','events'),('pre-repo','home_services'),('pre-repo','transport_providers'),
    -- pre-repo (dashboard-era), first given a policy by 20261079: the duty screen's coordinates.
    ('pre-repo','pharmacy_coords'),
    ('pre-repo','properties'),('pre-repo','beaches'),('pre-repo','landmarks'),
    ('pre-repo','bus_routes'),('pre-repo','estate_agencies'),('pre-repo','estate_agents'),
    -- Bağlantı & eSIM landing link targets (1113).
    ('1113_connectivity_links','connectivity_links'),
    -- Onboarding v2 offer counter (20261202): registered ahead of the apply; red until it runs.
    ('20261202_onboarding_events','onboarding_events'),
    -- House banner daily counters (20261227): registered ahead of the apply; red until it runs.
    ('20261227_ad_house_daily','ad_house_daily'),
    -- Duyuru share daily counters (20261252): registered ahead of the apply; red until it runs.
    ('20261252_announcement_share_daily','announcement_share_daily'),
    -- Events social (20261260 / 20261261): the share counter, the private going list, the send-once reminder ledger and the run log; registered ahead of the apply; red until it runs.
    ('20261260_event_share_daily','event_share_daily'),
    ('20261261_event_going','event_going'),
    ('20261261_event_going','event_reminder_sends'),
    ('20261261_event_going','event_reminder_runs'),
    -- 20261266: pending photo changes of live Keşfet places (RLS, one SELECT policy, written only by the three RPCs; the H token owns the shape); red until applied.
    ('20261266_place_photo_changes','place_photo_changes'),
    -- KTFF football (20261228): registered ahead of the apply; red until it runs.
    ('20261228_live_scores_ktff','ktff_leagues'),
    ('20261228_live_scores_ktff','ktff_standings'),
    ('20261228_live_scores_ktff','ktff_fixtures'),
    ('20261228_live_scores_ktff','ktff_sync_state'),
    ('20261228_live_scores_ktff','ktff_logo_failures'),
    -- Canlı Skor follow (20261275): the private follow tables, the switch, the send-once ledger and the run log; registered ahead of the apply; red until it runs.
    ('20261275_ktff_follow','ktff_team_follows'),
    ('20261275_ktff_follow','ktff_match_follows'),
    ('20261275_ktff_follow','ktff_follow_settings'),
    ('20261275_ktff_follow','ktff_follow_sends'),
    ('20261275_ktff_follow','ktff_follow_runs'),
    -- 20261283: the no-push-token markers (service_role only); registered ahead of the apply; red until it runs.
    ('20261283_ktff_follow_no_token','ktff_follow_no_token'),
    -- Döveç projects (20261229): registered ahead of the apply; red until it runs.
    ('20261229_dovec_projects','dovec_settings'),
    ('20261229_dovec_projects','dovec_projects'),
    ('20261229_dovec_projects','dovec_leads'),
    ('20261229_dovec_projects','dovec_project_coords'),
    -- Döveç health watchdog (20261241): what it announced last time; registered ahead of the apply; red until it runs.
    ('20261241_dovec_health_watchdog','dovec_health_alert_state')
  ) e(m,o)

  UNION ALL
  -- ── B. COLUMNS (the `area`-class risk — post-capture ALTERs) ───────────────
  SELECT 'B-column', e.m, e.t||'.'||e.c,
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns ic
                WHERE ic.table_schema='public' AND ic.table_name=e.t AND ic.column_name=e.c)
              THEN 'OK' ELSE 'MISSING' END
  FROM (VALUES
    -- Araç Kiralama (20261255): firm page columns, car seats / season rates, the tap's vehicle_id; registered ahead of the apply; red until it runs.
    ('20261255_rental_firms','dealers','profile_i18n'),
    ('20261255_rental_firms','dealers','airport_delivery'),
    ('20261255_rental_firms','dealers','airport_fee'),
    ('20261255_rental_firms','dealers','desk_languages'),
    ('20261255_rental_firms','dealers','min_days'),
    ('20261255_rental_firms','dealers','min_age'),
    ('20261255_rental_firms','dealers','min_licence_years'),
    ('20261255_rental_firms','dealers','deposit_amount'),
    ('20261255_rental_firms','dealers','excess_amount'),
    ('20261255_rental_firms','dealers','currency'),
    ('20261255_rental_firms','dealers','payment_methods'),
    ('20261255_rental_firms','dealers','sort_rank'),
    ('20261255_rental_firms','dealers','is_founding'),
    ('20261255_rental_firms','dealers','is_demo'),
    ('20261255_rental_firms','vehicles','seats'),
    ('20261255_rental_firms','vehicles','season_rates'),
    ('20261255_rental_firms','contact_events','vehicle_id'),
    -- 20261219: 13+ tick (Apple 5.1.1(v)); registered ahead of the apply; red until it runs.
    ('20261219_age_confirmed_at','profiles','age_confirmed_at'),
    -- Ehliyet driving schools (1108): registered ahead of the apply; red until it runs.
    ('1108_driving_schools','driving_schools','id'),
    ('1108_driving_schools','driving_schools','name'),
    ('1108_driving_schools','driving_schools','logo_key'),
    ('1108_driving_schools','driving_schools','phones'),
    ('1108_driving_schools','driving_schools','whatsapp'),
    ('1108_driving_schools','driving_schools','instagram_url'),
    ('1108_driving_schools','driving_schools','facebook_url'),
    ('1108_driving_schools','driving_schools','email'),
    ('1108_driving_schools','driving_schools','licence_classes'),
    ('1108_driving_schools','driving_schools','featured'),
    ('1108_driving_schools','driving_schools','sort_order'),
    ('1108_driving_schools','driving_schools','is_active'),
    ('1108_driving_schools','driving_schools','created_at'),
    ('1108_driving_schools','driving_schools','updated_at'),
    ('1108_driving_schools','driving_school_branches','id'),
    ('1108_driving_schools','driving_school_branches','school_id'),
    ('1108_driving_schools','driving_school_branches','region'),
    ('1108_driving_schools','driving_school_branches','address'),
    ('1108_driving_schools','driving_school_branches','lat'),
    ('1108_driving_schools','driving_school_branches','lng'),
    ('1108_driving_schools','driving_school_branches','geocode_source'),
    ('1108_driving_schools','driving_school_branches','sort_order'),
    -- Yeme-Icme eatery partners (1115): registered ahead of the apply; red until it runs.
    ('1115_eatery_partners','eatery_partners','id'),
    ('1115_eatery_partners','eatery_partners','slug'),
    ('1115_eatery_partners','eatery_partners','name'),
    ('1115_eatery_partners','eatery_partners','category'),
    ('1115_eatery_partners','eatery_partners','phone'),
    ('1115_eatery_partners','eatery_partners','whatsapp'),
    ('1115_eatery_partners','eatery_partners','website_url'),
    ('1115_eatery_partners','eatery_partners','menu_url'),
    ('1115_eatery_partners','eatery_partners','maps_url'),
    ('1115_eatery_partners','eatery_partners','region'),
    ('1115_eatery_partners','eatery_partners','address'),
    ('1115_eatery_partners','eatery_partners','lat'),
    ('1115_eatery_partners','eatery_partners','lng'),
    ('1115_eatery_partners','eatery_partners','geocode_source'),
    ('1115_eatery_partners','eatery_partners','opening_hours'),
    ('1115_eatery_partners','eatery_partners','logo_path'),
    ('1115_eatery_partners','eatery_partners','menu_verified_on'),
    ('1115_eatery_partners','eatery_partners','sort_order'),
    ('1115_eatery_partners','eatery_partners','is_active'),
    ('1115_eatery_partners','eatery_partners','created_at'),
    ('1115_eatery_partners','eatery_partners','updated_at'),
    -- 1121: an adult-only partner's Home slide keeps the 18+ gate (utils/stripSlides.js).
    ('1121_eatery_partners_adult_only','eatery_partners','adult_only'),
    -- 20261144: how a partner takes orders (whatsapp basket | phone). NOT NULL, no DEFAULT: the H token asserts both.
    ('20261144_eatery_order_method','eatery_partners','order_method'),
    -- 20261151: optional full-width header photo path (nullable, no DEFAULT); state asserted by an H token.
    ('20261151_eatery_partners_banner_path','eatery_partners','banner_path'),
    -- 20261157: the partner's own colour (nullable, lower-case hex); website ordering itself is an H token.
    ('20261157_eatery_order_website','eatery_partners','brand_color'),
    -- 20261157: an 18+ menu item (alcohol), hidden from guests / no DOB / under-18 by the app; shape is an H token.
    ('20261157_eatery_order_website','eatery_menu_items','adult_only'),
    -- 20261159: the partner's own dish id (website basket hand-off ?cart=); meaning is an H token.
    ('20261159_eatery_menu_items_partner_item_id','eatery_menu_items','partner_item_id'),
    ('1115_eatery_partners','eatery_menu_items','id'),
    ('1115_eatery_partners','eatery_menu_items','partner_id'),
    ('1115_eatery_partners','eatery_menu_items','section'),
    ('1115_eatery_partners','eatery_menu_items','section_order'),
    ('1115_eatery_partners','eatery_menu_items','name'),
    ('1115_eatery_partners','eatery_menu_items','description'),
    ('1115_eatery_partners','eatery_menu_items','price'),
    ('1115_eatery_partners','eatery_menu_items','currency'),
    ('1115_eatery_partners','eatery_menu_items','sort_order'),
    ('1115_eatery_partners','eatery_menu_items','is_available'),
    ('1115_eatery_partners','eatery_photos','id'),
    ('1115_eatery_partners','eatery_photos','partner_id'),
    ('1115_eatery_partners','eatery_photos','kind'),
    ('1115_eatery_partners','eatery_photos','storage_path'),
    ('1115_eatery_partners','eatery_photos','width'),
    ('1115_eatery_partners','eatery_photos','height'),
    ('1115_eatery_partners','eatery_photos','sort_order'),
    -- Yeme-Icme dish photos (1116): registered ahead of the apply; red until it runs.
    ('1116_eatery_dish_photos','eatery_menu_items','photo_path'),
    ('1116_eatery_dish_photos','eatery_menu_items','photo_width'),
    ('1116_eatery_dish_photos','eatery_menu_items','photo_height'),
    -- 1123: dish-finder tags (NULL = untagged).
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items','role'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items','protein'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items','spicy'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items','portion'),
    -- WhatsApp order proof (1125): registered ahead of the apply; red until it runs.
    ('20261125_eatery_orders','eatery_partners','order_requires_account'),
    ('20261125_eatery_orders','eatery_orders','id'),
    ('20261125_eatery_orders','eatery_orders','code'),
    ('20261125_eatery_orders','eatery_orders','partner_id'),
    ('20261125_eatery_orders','eatery_orders','lines'),
    ('20261125_eatery_orders','eatery_orders','total'),
    ('20261125_eatery_orders','eatery_orders','currency'),
    ('20261125_eatery_orders','eatery_orders','created_at'),
    ('20261125_eatery_orders','eatery_orders','expires_at'),
    ('20261125_eatery_orders','eatery_orders','first_viewed_at'),
    ('20261125_eatery_orders','eatery_orders','view_count'),
    ('20261125_eatery_orders','eatery_orders','created_by'),
    ('20261125_eatery_orders','eatery_orders','client_id'),
    ('20261125_eatery_orders','eatery_orders','created_as_guest'),
    -- Server-marked test orders (1132): registered ahead of the apply; red until it runs.
    ('20261141_duty_push_runs','duty_push_runs','id'),
    ('20261141_duty_push_runs','duty_push_runs','started_at'),
    ('20261141_duty_push_runs','duty_push_runs','finished_at'),
    ('20261141_duty_push_runs','duty_push_runs','duty_date'),
    ('20261141_duty_push_runs','duty_push_runs','outcome'),
    ('20261141_duty_push_runs','duty_push_runs','pharmacies'),
    ('20261141_duty_push_runs','duty_push_runs','notified'),
    ('20261141_duty_push_runs','duty_push_runs','notif_batches_failed'),
    ('20261141_duty_push_runs','duty_push_runs','push_attempted'),
    ('20261141_duty_push_runs','duty_push_runs','push_ok'),
    ('20261141_duty_push_runs','duty_push_runs','push_errors'),
    ('20261141_duty_push_runs','duty_push_runs','error_kinds'),
    -- 20261142: registered ahead of the apply; red until it runs.
    ('20261142_duty_push_runs_partial_retries','duty_push_runs','push_retries'),
    -- 20261251: receipt columns; registered ahead of the apply; red until it runs.
    ('20261251_duty_push_receipts','duty_push_runs','ticket_ids'),
    ('20261251_duty_push_receipts','duty_push_runs','receipts_checked_at'),
    ('20261251_duty_push_receipts','duty_push_runs','receipt_tickets'),
    ('20261251_duty_push_receipts','duty_push_runs','receipt_ok'),
    ('20261251_duty_push_receipts','duty_push_runs','receipt_errors'),
    ('20261251_duty_push_receipts','duty_push_runs','receipt_missing'),
    ('20261251_duty_push_receipts','duty_push_runs','receipt_kinds'),
    -- 20261175: weekend digest switch + run log; registered ahead of the apply; red until it runs.
    ('20261175_weekend_digest','profiles','weekend_digest'),
    ('20261175_weekend_digest','weekend_digest_runs','id'),
    ('20261175_weekend_digest','weekend_digest_runs','started_at'),
    ('20261175_weekend_digest','weekend_digest_runs','finished_at'),
    ('20261175_weekend_digest','weekend_digest_runs','mode'),
    ('20261175_weekend_digest','weekend_digest_runs','outcome'),
    ('20261175_weekend_digest','weekend_digest_runs','events'),
    ('20261175_weekend_digest','weekend_digest_runs','notified'),
    ('20261175_weekend_digest','weekend_digest_runs','notif_batches_failed'),
    ('20261175_weekend_digest','weekend_digest_runs','push_attempted'),
    ('20261175_weekend_digest','weekend_digest_runs','push_ok'),
    ('20261175_weekend_digest','weekend_digest_runs','push_errors'),
    ('20261175_weekend_digest','weekend_digest_runs','error_kinds'),
    -- 20261163: oli_messages (exact column set asserted in H).
    ('20261163_oli_messages','oli_messages','id'),
    ('20261163_oli_messages','oli_messages','user_id'),
    ('20261163_oli_messages','oli_messages','role'),
    ('20261163_oli_messages','oli_messages','body'),
    ('20261163_oli_messages','oli_messages','payload'),
    ('20261163_oli_messages','oli_messages','created_at'),
    -- 20261205: data jobs; registered ahead of the apply; red until it runs.
    ('20261205_data_jobs','data_jobs','key'),
    ('20261205_data_jobs','data_jobs','runner'),
    ('20261205_data_jobs','data_jobs','kind'),
    ('20261205_data_jobs','data_jobs','cron_jobnames'),
    ('20261205_data_jobs','data_jobs','schedule_note'),
    ('20261205_data_jobs','data_jobs','switchable'),
    ('20261205_data_jobs','data_jobs','paused'),
    ('20261205_data_jobs','data_jobs','paused_note'),
    ('20261205_data_jobs','data_jobs','paused_by'),
    ('20261205_data_jobs','data_jobs','paused_at'),
    ('20261205_data_jobs','data_jobs','expected_every'),
    ('20261205_data_jobs','data_jobs','sort'),
    ('20261205_data_jobs','data_job_runs','id'),
    ('20261205_data_jobs','data_job_runs','job_key'),
    ('20261205_data_jobs','data_job_runs','started_at'),
    ('20261205_data_jobs','data_job_runs','finished_at'),
    ('20261205_data_jobs','data_job_runs','outcome'),
    ('20261205_data_jobs','data_job_runs','error_class'),
    ('20261205_data_jobs','data_job_runs','source'),
    ('20261205_data_jobs','data_job_runs','run_ref'),
    -- 20261210 / 20261211: the grace start and the watchdog state; registered ahead of the apply; red until it runs.
    ('20261210_data_jobs_switches','data_jobs','records_expected_from'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state','job_key'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state','last_attention'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state','last_paused'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state','alerted_at'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state','reminded_at'),
    ('20261250_daily_health_checks','data_job_runs','checks'),
    ('20261250_daily_health_checks','data_jobs_alert_state','last_checks'),
    ('20261250_daily_health_checks','data_job_check_labels','code'),
    ('20261250_daily_health_checks','data_job_check_labels','label'),
    ('20261253_daily_health_item_names','data_job_check_labels','label_item'),
    -- 20261217: the admin-push ledger's 13 columns; registered ahead of the apply; red until it runs.
    ('20261217_admin_push_sends','admin_push_sends','request_id'),
    ('20261217_admin_push_sends','admin_push_sends','kind'),
    ('20261217_admin_push_sends','admin_push_sends','test'),
    ('20261217_admin_push_sends','admin_push_sends','admin_id'),
    ('20261217_admin_push_sends','admin_push_sends','created_at'),
    ('20261217_admin_push_sends','admin_push_sends','finished_at'),
    ('20261217_admin_push_sends','admin_push_sends','outcome'),
    ('20261217_admin_push_sends','admin_push_sends','recipients'),
    ('20261217_admin_push_sends','admin_push_sends','notified'),
    ('20261217_admin_push_sends','admin_push_sends','push_attempted'),
    ('20261217_admin_push_sends','admin_push_sends','push_ok'),
    ('20261217_admin_push_sends','admin_push_sends','push_errors'),
    ('20261217_admin_push_sends','admin_push_sends','error_kinds'),
    -- 20261165: the columns the read policies, the guard and the report flow depend on (column count in H).
    ('20261165_vehicles','vehicles','status'),
    ('20261165_vehicles','vehicles','expires_at'),
    ('20261165_vehicles','vehicles','owner_id'),
    ('20261165_vehicles','vehicles','dealer_id'),
    ('20261165_vehicles','vehicles','source_site'),
    ('20261165_vehicles','vehicles','content_hash'),
    ('20261165_vehicles','vehicles','hidden_at'),
    ('20261165_vehicles','vehicles','hidden_reason'),
    ('20261165_vehicles','dealers','is_active'),
    ('20261165_vehicles','vehicle_sources','is_active'),
    ('20261165_vehicles','vehicle_images','storage_path'),
    -- 20261183/84: Bandabuliya. The columns the read policies, the guards, the notice gate and the listing chat depend on.
    ('20261183_marketplace_listings','marketplace_listings','status'),
    ('20261183_marketplace_listings','marketplace_listings','owner_id'),
    ('20261183_marketplace_listings','marketplace_listings','expires_at'),
    ('20261183_marketplace_listings','marketplace_listings','bumped_at'),
    ('20261183_marketplace_listings','marketplace_listings','deleted_at'),
    ('20261183_marketplace_listings','marketplace_listings','hidden_at'),
    ('20261183_marketplace_listings','marketplace_listings','hidden_reason'),
    ('20261183_marketplace_listings','marketplace_photos','listing_id'),
    ('20261183_marketplace_listings','marketplace_photos','status'),
    ('20261183_marketplace_listings','marketplace_photos','storage_path'),
    ('20261183_marketplace_listings','marketplace_photos','position'),
    ('20261183_marketplace_listings','profiles','marketplace_notice_at'),
    ('20261183_marketplace_listings','profiles','marketplace_notice_version'),
    ('20261184_marketplace_messaging','conversations','kind'),
    ('20261184_marketplace_messaging','conversations','listing_id'),
    -- 20261192: the listing a Bandabuliya photo-decision notice opens. marketplace-photo-review writes it (and retries without it on a DB lacking it).
    ('20261192_notifications_listing_id','notifications','listing_id'),
    -- 20261186: dealer consent (service_role only); red until it runs.
    ('20261186_vehicles_dealer_import','dealers','consent_date'),
    ('20261186_vehicles_dealer_import','dealers','consent_note'),
    -- 20261143: partner_booking_requests (no identifier column; asserted as an absence in H).
    ('20261143_partner_booking_requests','partner_booking_requests','id'),
    ('20261143_partner_booking_requests','partner_booking_requests','partner'),
    ('20261143_partner_booking_requests','partner_booking_requests','apartment'),
    ('20261143_partner_booking_requests','partner_booking_requests','check_in'),
    ('20261143_partner_booking_requests','partner_booking_requests','check_out'),
    ('20261143_partner_booking_requests','partner_booking_requests','guests'),
    ('20261143_partner_booking_requests','partner_booking_requests','created_at'),
    ('20261132_eatery_orders_is_test','eatery_orders','is_test'),
    ('20261132_eatery_orders_is_test','order_testers','uid_sha256'),
    ('20261132_eatery_orders_is_test','order_testers','added_at'),
    ('20261132_eatery_orders_is_test','order_testers','note'),
    -- Order status (20261193): registered ahead of the apply; red until it runs.
    ('20261193_eatery_order_status','eatery_partners','order_status_enabled'),
    ('20261193_eatery_order_status','eatery_orders','fulfilment'),
    ('20261193_eatery_order_status','eatery_orders','status'),
    ('20261193_eatery_order_status','eatery_orders','status_at'),
    ('20261193_eatery_order_status','eatery_orders','cancel_reason'),
    ('20261193_eatery_order_status','eatery_orders','notify_token'),
    ('20261193_eatery_order_status','eatery_orders','notify_lang'),
    ('20261193_eatery_order_status','eatery_order_events','id'),
    ('20261193_eatery_order_status','eatery_order_events','order_id'),
    ('20261193_eatery_order_status','eatery_order_events','status'),
    ('20261193_eatery_order_status','eatery_order_events','cancel_reason'),
    ('20261193_eatery_order_status','eatery_order_events','at'),
    ('20261193_eatery_order_status','eatery_order_events','device_id'),
    -- Per-dish options (1134): registered ahead of the apply; red until it runs.
    ('20261134_eatery_item_options','eatery_item_options','id'),
    ('20261134_eatery_item_options','eatery_item_options','item_id'),
    ('20261134_eatery_item_options','eatery_item_options','kind'),
    ('20261134_eatery_item_options','eatery_item_options','label_i18n'),
    ('20261134_eatery_item_options','eatery_item_options','message_tr'),
    ('20261134_eatery_item_options','eatery_item_options','price'),
    ('20261134_eatery_item_options','eatery_item_options','max_qty'),
    ('20261134_eatery_item_options','eatery_item_options','sort_order'),
    ('20261134_eatery_item_options','eatery_item_options','is_available'),
    -- Institutions outside the TRNC (1095). The Student Hub and both pickers select country.
    ('1095_institutions_country','institutions','country'),
    ('1095_institutions_country','institutions','city_name'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','checkins','google_place_id'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','profiles','checkins_public'),
    ('1092_checkins','profiles','checkins_notice_at'),
    ('1092_checkins','profiles','checkins_notice_version'),
    ('0621_provider_verification','facility_change_requests','rejection_reason'),
    ('0621_provider_verification','claim_requests','rejection_reason'),
    ('0712_ugc_moderation','reviews','hidden_at'),
    ('0712_ugc_moderation','reviews','hidden_reason'),
    ('0712_ugc_moderation','questions','hidden_at'),
    ('0712_ugc_moderation','answers','hidden_at'),
    ('0712_ugc_moderation','profiles','ugc_banned_until'),
    ('0926_moderation_rejection_log','blocked_terms','hit_count'),
    ('0928_ugc_soft_delete','reviews','deleted_at'),
    ('0928_ugc_soft_delete','questions','deleted_at'),
    ('0926_moderation_rejection_log','blocked_terms','last_hit_at'),
    ('0719_claim_evidence_and_guard','claim_requests','verified_by'),
    ('0719_claim_evidence_and_guard','claim_requests','verified_at'),
    ('0719_claim_rename_and_tax_no','claim_requests','tax_registration_no'),
    -- DELIBERATELY ABSENT: claim_requests.kteb_confirmed and appointments.service_type.
    -- Both columns were DROPPED on purpose by 0902_capture_schema_drift, so listing them
    -- here reported MISSING forever. The H-version section already asserts their absence
    -- as the PASSING state. Do not re-add them: a drift checker carrying known-false
    -- positives teaches the reader to skim, and the next real MISSING gets skimmed too.
    ('0722_job_postings_business_paid_tier','job_postings','poster_type'),
    ('0722_job_postings_business_paid_tier','job_postings','payment_status'),
    ('0722_job_postings_business_paid_tier','job_postings','paid_at'),
    ('0722_job_postings_business_paid_tier','job_postings','payment_ref'),
    ('0723_place_photo_credits','landmarks','photo_credits'),
    ('0723_place_photo_credits','beaches','photo_credits'),
    ('0725_grooming_directory','facilities','category'),
    ('0731_garages_directory','facilities','service_types'),
    ('0803_facility_report_moderation','facilities','hidden_at'),
    ('0803_facility_report_moderation','facilities','hidden_reason'),
    ('0805_facilities_city','facilities','city'),
    ('0806_facilities_area','facilities','area'),                 -- known gap
    ('0808_facility_featured_tier','facilities','featured_until'),
    ('0808_facility_featured_tier','facilities','featured_requested_at'),
    ('0809_featured_expiry_reminder','facilities','featured_reminded_at'),
    ('0811_facilities_service_prices','facilities','service_prices'),
    -- ── Slice 1: public health facilities. `sector` is the one that matters most
    --    here: facilities_public_type_sector_check and the claim guard both read it,
    --    so if it reads MISSING the guard is silently passing every claim.
    ('0911_facilities_public_health','facilities','sector'),
    ('0911_facilities_public_health','facilities','public_facility_type'),
    ('0911_facilities_public_health','facilities','tier'),
    ('0911_facilities_public_health','facilities','parent_facility_id'),
    ('0911_facilities_public_health','facilities','name_official'),
    -- ── Explore photo attribution. The column was applied BY HAND before its migration
    --    file existed, which is exactly the `area`-class failure this section is for:
    --    unregistered, so invisible to the check. Registered retroactively by 0917.
    ('0917_place_photo_attribution','places','photo_attribution'),
    ('0919_facilities_geocode_provenance','facilities','geocode_source'),
    ('0919_facilities_geocode_provenance','facilities','geocode_tier'),
    ('0919_facilities_geocode_provenance','facilities','geocode_corroboration'),
    ('0919_facilities_geocode_provenance','facilities','geocoded_at'),
    ('0917_place_photo_attribution','beaches','photo_attribution'),
    ('0917_place_photo_attribution','landmarks','photo_attribution'),
    ('0812_module_waitlist','module_waitlist','notified_at'),
    ('0824_place_moderation','places','hidden_at'),
    ('0824_place_moderation','places','hidden_reason'),
    ('0825_places_column_guards','places','featured_until'),
    ('0825_places_column_guards','places','featured_requested_at'),
    ('0829_place_resubmit','places','resubmit_count'),
    ('0830_events_gisekibris_import','events','source_image_url'),
    ('0830_events_gisekibris_import','events','description_i18n'),
    -- ── Slice 1: accommodation partner feed ──
    ('0904_accommodation_partner_feed','properties','source'),
    ('0904_accommodation_partner_feed','properties','external_id'),
    ('0904_accommodation_partner_feed','properties','source_url'),
    ('0904_accommodation_partner_feed','properties','last_seen_at'),
    ('0904_accommodation_partner_feed','properties','content_hash'),
    ('0904_accommodation_partner_feed','properties','updated_at'),
    ('0904_accommodation_partner_feed','properties','published_at'),
    ('0904_accommodation_partner_feed','properties','deed_type'),
    ('0904_accommodation_partner_feed','properties','net_area_sqm'),
    ('0904_accommodation_partner_feed','properties','plot_sqm'),
    ('0904_accommodation_partner_feed','properties','covered_area_sqm'),
    ('0904_accommodation_partner_feed','properties','floor'),
    ('0904_accommodation_partner_feed','properties','total_floors'),
    ('0904_accommodation_partner_feed','properties','building_age_band'),
    ('0904_accommodation_partner_feed','properties','living_rooms'),
    ('0904_accommodation_partner_feed','properties','ensuite_count'),
    ('0904_accommodation_partner_feed','properties','deposit'),
    ('0904_accommodation_partner_feed','properties','deposit_currency'),
    ('0904_accommodation_partner_feed','properties','min_term_months'),
    ('0904_accommodation_partner_feed','properties','bills_included'),
    ('0904_accommodation_partner_feed','properties','amenities'),
    ('0904_accommodation_partner_feed','properties','area'),
    ('0904_accommodation_partner_feed','properties','development_name'),
    ('0904_accommodation_partner_feed','properties','swap_available'),
    ('0904_accommodation_partner_feed','properties','gated_community'),
    ('0904_accommodation_partner_feed','properties','location_precision'),
    ('0904_accommodation_partner_feed','property_images','source_url'),
    ('0904_accommodation_partner_feed','property_images','content_hash'),
    ('0904_accommodation_partner_feed','property_images','is_primary'),
    ('0904_accommodation_partner_feed','estate_agencies','contact_name'),
    ('0904_accommodation_partner_feed','estate_agencies','contact_phone'),
    ('0904_accommodation_partner_feed','estate_agencies','contact_whatsapp'),
    -- Fallback number for a towing firm. The list query selects *, so a missing column
    -- here is not a cosmetic gap — PostgREST 42703s and the whole directory fails to load.
    ('0908_towing_phone_secondary','towing_companies','phone_secondary'),
    -- ── Profile completion gate (Slice 1). The wizard writes every one of these on a
    --    single screen, so ONE missing column is a 42703 that kills the whole gate for
    --    every user — and the gate is a HARD BLOCK, so the app becomes unusable rather
    --    than degraded. display_name_normalized is the load-bearing one: it is the key
    --    the unique index is built on, so if it reads MISSING while display_name exists,
    --    duplicate names are being accepted right now.
    ('1001_profile_completion','profiles','first_name'),
    ('1001_profile_completion','profiles','last_name'),
    ('1001_profile_completion','profiles','display_name'),
    ('1001_profile_completion','profiles','display_name_normalized'),
    ('1001_profile_completion','profiles','date_of_birth'),
    -- ad_banners: position + module REPLACED the flat `slot` id (1009). Section A sees
    -- the table and cannot see which shape it is in; a half-applied restructure leaves
    -- the table present with the OLD column and every client read returns nothing,
    -- which looks exactly like an unsold slot.
    ('1009_ad_position_module','ad_banners','position'),
    ('1009_ad_position_module','ad_banners','module'),
    ('1001_profile_completion','profiles','region'),
    ('1001_profile_completion','profiles','resident_status'),
    ('1001_profile_completion','profiles','resident_status_updated_at'),
    ('1001_profile_completion','profiles','student_level'),
    ('1001_profile_completion','profiles','display_preference'),
    ('1001_profile_completion','profiles','profile_completed_at'),
    ('1001_profile_completion','profiles','profile_schema_version'),
    ('1001_profile_completion','profiles','age_ineligible'),
    ('1001_profile_completion','profiles','nationality_code'),
    -- Consent (1016). Four columns, and the wizard does NOT write them — the signup
    -- checkbox does. If they read MISSING the consent write fails with 42703 inside the
    -- signup flow, which is the one place a user cannot route around.
    ('1016_profile_consent','profiles','terms_version'),
    ('1016_profile_consent','profiles','terms_accepted_at'),
    ('1016_profile_consent','profiles','terms_locale'),
    ('1016_profile_consent','profiles','marketing_opt_in_at'),
    -- home_services gained multi-district coverage for the TadilArt partnership. If this
    -- reads MISSING, HomeServicesScreen's district filter (.contains on this column)
    -- matches nothing and EVERY district chip returns an empty list — which looks like
    -- "no providers in this area", the module's own normal empty state.
    ('1010_hs_coverage','home_services','coverage_districts'),
    -- Partner-only visibility. If this reads MISSING, hs_select_public references a
    -- column that is not there and EVERY read of home_services errors — the module and
    -- the home-services arm of global search both fail, not degrade.
    ('1012_hs_partner_only','home_services','is_partner'),
    -- Student tasks (1017). Listed although the tables are new in the same file, because
    -- an EARLIER DRAFT of 20261017 created both tables without these: section A would read
    -- OK against that draft. external_url is in fetchTasks' select, so MISSING there is a
    -- 42703 that empties the whole Tasks tab. The two source columns are read only by the
    -- file's footer staleness query.
    ('1017_student_tasks','student_task_i18n','external_url'),
    ('1017_student_tasks','student_tasks','source_name'),
    ('1017_student_tasks','student_tasks','source_checked_at'),
    -- Student affiliation (1024). App.js PROFILE_COLUMNS is an explicit list, so these do
    -- not break today's reads if MISSING — they break the slice-2 wizard's first write.
    ('1024_student_affiliation','institutions','website_url'),
    -- places provenance (1045). Written only by service_role; places_guard_source locks it.
    ('1045_places_source','places','source'),
    ('1045_places_source','places','source_id'),
    -- EEMD visiting info (1155). In BROWSE_COLS + PLACE_COLS: MISSING is a 42703 that empties Explore.
    ('1155_places_official_visit','places','official_visit'),
    -- The owner's badge switch (1056). Read only by get_profile_route_badges (DEFINER).
    ('1056_route_medals','profiles','route_badges_public'),
    -- Gişe Kıbrıs sync liveness (1058). Stamped every run; read by check-gisekibris-staleness.
    ('1058_events_last_seen_at','events','last_seen_at'),
    -- Hotel geocode provenance (1060). HotelsTab selects none of these today; the geocoder
    -- and the importer's coordinate rule both read them.
    ('1060_hotels_geocode_provenance','hotels','geocode_source'),
    ('1060_hotels_geocode_provenance','hotels','geocode_tier'),
    ('1060_hotels_geocode_provenance','hotels','geocode_corroboration'),
    ('1060_hotels_geocode_provenance','hotels','geocoded_at'),
    -- The Places place ID (1061). Since 1062 also the trace of every google_places pin (known risk).
    ('1061_hotels_places_crosscheck','hotels','google_place_id'),
    -- KITOB guide content (1063). HotelsTab selects all three once applied: MISSING = 42703 on the tab.
    ('1063_hotels_kitob_guide','hotels','photo_source'),
    ('1063_hotels_kitob_guide','hotels','description_i18n'),
    ('1063_hotels_kitob_guide','hotels','kitob_page_url'),
    -- 1064. The card's swipeable photos, cover first. HotelsTab selects it: MISSING = 42703 on the tab.
    ('1064_hotels_gallery','hotels','gallery_urls'),
    -- 1065. Credit for a free-licence (Commons) photo. HotelsTab selects it: MISSING = 42703 on the tab.
    ('1065_hotels_commons_credit','hotels','photo_credit'),
    -- 1066. What a notification is. App.js selects it: MISSING = 42703, the notifications list renders empty.
    ('1066_notification_type','notifications','type'),
    -- 1071. The provider's logo URL (sync-only) and the F1 session kind.
    ('1071_live_scores_followup','teams','source_logo_url'),
    ('1071_live_scores_followup','f1_races','session_type'),
    -- 1077. League display names by full language name; the app falls back to name.
    ('1077_live_scores_international','leagues','name_i18n'),
    -- 1083. HotelRunner booking link. HotelsTab selects it: MISSING = 42703 on the tab.
    ('1083_hotels_hotelrunner','hotels','hotelrunner_url'),
    -- 1087. The thread a message row opens. utils/notificationRoute.js selects it (falls back on 42703).
    ('1087_notifications_conversation_id','notifications','conversation_id'),
    -- 1112. App language on a KKTCELL handoff tap. The outbox sends it only for connectivity taps.
    ('1112_contact_events_connectivity','contact_events','lang'),
    -- 1157. The dish a website-order handoff tap came from (eatery only). The outbox sends it only for those taps.
    ('20261157_eatery_order_website','contact_events','item_id'),
    -- 1113. The new eSIM landing reads every one of these (lib/connectivity.js fetchLinks).
    ('1113_connectivity_links','connectivity_links','id'),
    ('1113_connectivity_links','connectivity_links','operator_id'),
    ('1113_connectivity_links','connectivity_links','slug'),
    ('1113_connectivity_links','connectivity_links','url'),
    ('1113_connectivity_links','connectivity_links','sort_order'),
    ('1113_connectivity_links','connectivity_links','is_active'),
    ('1113_connectivity_links','connectivity_links','created_at'),
    -- 1129. The landing's logo square resolves it through constants/partnerAssets.js.
    ('1129_connectivity_logo_key','connectivity_operators','logo_key'),
    -- 20261202. The app inserts event, platform, runtime_version; id and created_at are the server's.
    ('20261202_onboarding_events','onboarding_events','id'),
    ('20261202_onboarding_events','onboarding_events','event'),
    ('20261202_onboarding_events','onboarding_events','platform'),
    ('20261202_onboarding_events','onboarding_events','runtime_version'),
    ('20261202_onboarding_events','onboarding_events','created_at'),
    -- 20261227. Exactly these five and no person column: the H token owns "no sixth column".
    ('20261227_ad_house_daily','ad_house_daily','day'),
    ('20261227_ad_house_daily','ad_house_daily','position'),
    ('20261227_ad_house_daily','ad_house_daily','module'),
    ('20261227_ad_house_daily','ad_house_daily','view_count'),
    ('20261227_ad_house_daily','ad_house_daily','tap_count'),
    -- 20261252. Exactly these four and no person column: the H token owns "no fifth column".
    ('20261252_announcement_share_daily','announcement_share_daily','day'),
    ('20261252_announcement_share_daily','announcement_share_daily','announcement_id'),
    ('20261252_announcement_share_daily','announcement_share_daily','event'),
    ('20261252_announcement_share_daily','announcement_share_daily','n'),
    -- Events social (20261260 / 20261261): every column; the H tokens own the exact column set of event_share_daily; red until applied.
    ('20261260_event_share_daily','event_share_daily','day'),
    ('20261260_event_share_daily','event_share_daily','event_id'),
    ('20261260_event_share_daily','event_share_daily','event'),
    ('20261260_event_share_daily','event_share_daily','n'),
    ('20261261_event_going','event_going','user_id'),
    ('20261261_event_going','event_going','event_id'),
    ('20261261_event_going','event_going','created_at'),
    -- 20261266: every column of place_photo_changes (the H token owns the exact set of seven); red until applied.
    ('20261266_place_photo_changes','place_photo_changes','id'),
    ('20261266_place_photo_changes','place_photo_changes','place_id'),
    ('20261266_place_photo_changes','place_photo_changes','submitted_by'),
    ('20261266_place_photo_changes','place_photo_changes','photos'),
    ('20261266_place_photo_changes','place_photo_changes','new_paths'),
    ('20261266_place_photo_changes','place_photo_changes','new_object_ids'),
    ('20261266_place_photo_changes','place_photo_changes','created_at'),
    ('20261261_event_going','event_reminder_sends','user_id'),
    ('20261261_event_going','event_reminder_sends','event_id'),
    ('20261261_event_going','event_reminder_sends','kind'),
    ('20261261_event_going','event_reminder_sends','sent_at'),
    ('20261261_event_going','event_reminder_runs','id'),
    ('20261261_event_going','event_reminder_runs','started_at'),
    ('20261261_event_going','event_reminder_runs','finished_at'),
    ('20261261_event_going','event_reminder_runs','outcome'),
    ('20261261_event_going','event_reminder_runs','claimed'),
    ('20261261_event_going','event_reminder_runs','off_sale_events'),
    ('20261261_event_going','event_reminder_runs','push_attempted'),
    ('20261261_event_going','event_reminder_runs','push_ok'),
    ('20261261_event_going','event_reminder_runs','push_errors'),
    ('20261261_event_going','event_reminder_runs','error_kinds'),
    -- 20261228: every column the app (and the sync function) reads or writes.
    ('20261228_live_scores_ktff','ktff_leagues','league_id'),
    ('20261228_live_scores_ktff','ktff_leagues','name_tr'),
    ('20261228_live_scores_ktff','ktff_leagues','name_en'),
    ('20261228_live_scores_ktff','ktff_leagues','logo_url'),
    ('20261228_live_scores_ktff','ktff_leagues','source_logo_url'),
    ('20261228_live_scores_ktff','ktff_leagues','available_weeks'),
    ('20261228_live_scores_ktff','ktff_leagues','current_week'),
    ('20261228_live_scores_ktff','ktff_leagues','legend'),
    ('20261228_live_scores_ktff','ktff_leagues','updated_at'),
    ('20261228_live_scores_ktff','ktff_standings','league_id'),
    ('20261228_live_scores_ktff','ktff_standings','team_id'),
    ('20261228_live_scores_ktff','ktff_standings','rank'),
    ('20261228_live_scores_ktff','ktff_standings','team_tr'),
    ('20261228_live_scores_ktff','ktff_standings','team_en'),
    ('20261228_live_scores_ktff','ktff_standings','logo_url'),
    ('20261228_live_scores_ktff','ktff_standings','source_logo_url'),
    ('20261228_live_scores_ktff','ktff_standings','played'),
    ('20261228_live_scores_ktff','ktff_standings','won'),
    ('20261228_live_scores_ktff','ktff_standings','drawn'),
    ('20261228_live_scores_ktff','ktff_standings','lost'),
    ('20261228_live_scores_ktff','ktff_standings','goals_for'),
    ('20261228_live_scores_ktff','ktff_standings','goals_against'),
    ('20261228_live_scores_ktff','ktff_standings','goal_difference'),
    ('20261228_live_scores_ktff','ktff_standings','points'),
    ('20261228_live_scores_ktff','ktff_standings','marker_id'),
    ('20261228_live_scores_ktff','ktff_standings','marker_color'),
    ('20261228_live_scores_ktff','ktff_standings','marker_text_color'),
    ('20261228_live_scores_ktff','ktff_standings','updated_at'),
    ('20261228_live_scores_ktff','ktff_fixtures','match_id'),
    ('20261228_live_scores_ktff','ktff_fixtures','league_id'),
    ('20261228_live_scores_ktff','ktff_fixtures','week'),
    ('20261228_live_scores_ktff','ktff_fixtures','home_team_tr'),
    ('20261228_live_scores_ktff','ktff_fixtures','home_team_en'),
    ('20261228_live_scores_ktff','ktff_fixtures','away_team_tr'),
    ('20261228_live_scores_ktff','ktff_fixtures','away_team_en'),
    ('20261228_live_scores_ktff','ktff_fixtures','home_logo_url'),
    ('20261228_live_scores_ktff','ktff_fixtures','away_logo_url'),
    ('20261228_live_scores_ktff','ktff_fixtures','home_source_logo_url'),
    ('20261228_live_scores_ktff','ktff_fixtures','away_source_logo_url'),
    ('20261228_live_scores_ktff','ktff_fixtures','home_score'),
    ('20261228_live_scores_ktff','ktff_fixtures','away_score'),
    ('20261228_live_scores_ktff','ktff_fixtures','match_local'),
    ('20261228_live_scores_ktff','ktff_fixtures','kickoff_at'),
    ('20261228_live_scores_ktff','ktff_fixtures','updated_at'),
    ('20261228_live_scores_ktff','ktff_sync_state','endpoint'),
    ('20261228_live_scores_ktff','ktff_sync_state','etag'),
    ('20261228_live_scores_ktff','ktff_sync_state','last_status'),
    ('20261228_live_scores_ktff','ktff_sync_state','last_attempt_at'),
    ('20261228_live_scores_ktff','ktff_sync_state','last_success_at'),
    ('20261228_live_scores_ktff','ktff_sync_state','next_allowed_at'),
    ('20261228_live_scores_ktff','ktff_sync_state','fail_count'),
    ('20261228_live_scores_ktff','ktff_logo_failures','source_url'),
    ('20261228_live_scores_ktff','ktff_logo_failures','failed_at'),
    ('20261228_live_scores_ktff','ktff_logo_failures','fail_count'),
    -- Canlı Skor follow (20261275): every column; the H token owns the three new ktff_fixtures column types; red until applied.
    ('20261275_ktff_follow','ktff_fixtures','home_team_id'),
    ('20261275_ktff_follow','ktff_fixtures','away_team_id'),
    ('20261275_ktff_follow','ktff_fixtures','scored_at'),
    -- 20261275: the counts-only run detail (nullable jsonb; the H token owns its CHECK, setter and grants).
    ('20261275_ktff_follow','data_job_runs','detail'),
    ('20261275_ktff_follow','ktff_team_follows','user_id'),
    ('20261275_ktff_follow','ktff_team_follows','team_id'),
    ('20261275_ktff_follow','ktff_team_follows','league_id'),
    ('20261275_ktff_follow','ktff_team_follows','team_name'),
    ('20261275_ktff_follow','ktff_team_follows','created_at'),
    ('20261275_ktff_follow','ktff_match_follows','user_id'),
    ('20261275_ktff_follow','ktff_match_follows','match_id'),
    ('20261275_ktff_follow','ktff_match_follows','created_at'),
    ('20261275_ktff_follow','ktff_follow_settings','user_id'),
    ('20261275_ktff_follow','ktff_follow_settings','push_on'),
    ('20261275_ktff_follow','ktff_follow_settings','updated_at'),
    ('20261275_ktff_follow','ktff_follow_sends','user_id'),
    ('20261275_ktff_follow','ktff_follow_sends','match_id'),
    ('20261275_ktff_follow','ktff_follow_sends','kind'),
    ('20261275_ktff_follow','ktff_follow_sends','announced_kickoff_at'),
    ('20261275_ktff_follow','ktff_follow_sends','re_reminded'),
    ('20261275_ktff_follow','ktff_follow_sends','sent_home_score'),
    ('20261275_ktff_follow','ktff_follow_sends','sent_away_score'),
    ('20261275_ktff_follow','ktff_follow_sends','correction_noted'),
    ('20261275_ktff_follow','ktff_follow_sends','sent_at'),
    ('20261275_ktff_follow','ktff_follow_runs','id'),
    ('20261275_ktff_follow','ktff_follow_runs','started_at'),
    ('20261275_ktff_follow','ktff_follow_runs','finished_at'),
    ('20261275_ktff_follow','ktff_follow_runs','outcome'),
    ('20261275_ktff_follow','ktff_follow_runs','reminders'),
    ('20261275_ktff_follow','ktff_follow_runs','re_reminders'),
    ('20261275_ktff_follow','ktff_follow_runs','results'),
    ('20261275_ktff_follow','ktff_follow_runs','combined_pushes'),
    ('20261275_ktff_follow','ktff_follow_runs','corrections'),
    ('20261275_ktff_follow','ktff_follow_runs','push_attempted'),
    ('20261275_ktff_follow','ktff_follow_runs','push_ok'),
    ('20261275_ktff_follow','ktff_follow_runs','push_errors'),
    ('20261275_ktff_follow','ktff_follow_runs','error_kinds'),
    -- 20261283: the no-token count on a run, and the marker table's columns; red until applied.
    ('20261283_ktff_follow_no_token','ktff_follow_runs','no_token'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token','user_id'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token','match_id'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token','kind'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token','noted_at'),
    -- 20261283: the match-only push token and its language on the person's own settings row; red until applied.
    ('20261283_ktff_follow_no_token','ktff_follow_settings','push_token'),
    ('20261283_ktff_follow_no_token','ktff_follow_settings','push_lang'),
    -- Döveç projects (20261229): every column the sync and lead functions read or write; registered ahead of the apply; red until it runs.
    ('20261229_dovec_projects','dovec_settings','id'),
    ('20261229_dovec_projects','dovec_settings','published'),
    ('20261229_dovec_projects','dovec_settings','suspended'),
    ('20261229_dovec_projects','dovec_settings','whatsapp_e164'),
    ('20261229_dovec_projects','dovec_settings','last_good_sync_at'),
    ('20261229_dovec_projects','dovec_settings','last_run_at'),
    ('20261229_dovec_projects','dovec_settings','last_run_status'),
    ('20261229_dovec_projects','dovec_settings','last_run_detail'),
    ('20261229_dovec_projects','dovec_projects','id'),
    ('20261229_dovec_projects','dovec_projects','name'),
    ('20261229_dovec_projects','dovec_projects','city'),
    ('20261229_dovec_projects','dovec_projects','area'),
    ('20261229_dovec_projects','dovec_projects','status'),
    ('20261229_dovec_projects','dovec_projects','planned_delivery_month'),
    ('20261229_dovec_projects','dovec_projects','from_price'),
    ('20261229_dovec_projects','dovec_projects','currency'),
    ('20261229_dovec_projects','dovec_projects','available_units'),
    ('20261229_dovec_projects','dovec_projects','unit_types'),
    ('20261229_dovec_projects','dovec_projects','cover_url'),
    ('20261229_dovec_projects','dovec_projects','website_url'),
    ('20261229_dovec_projects','dovec_projects','listed'),
    ('20261229_dovec_projects','dovec_projects','first_seen_at'),
    ('20261229_dovec_projects','dovec_projects','last_seen_at'),
    ('20261229_dovec_projects','dovec_projects','delisted_at'),
    ('20261229_dovec_projects','dovec_projects','updated_at'),
    ('20261229_dovec_projects','dovec_projects','description'),
    ('20261229_dovec_projects','dovec_projects','gallery'),
    ('20261229_dovec_projects','dovec_projects','entity_uuid'),
    ('20261229_dovec_projects','dovec_projects','latitude'),
    ('20261229_dovec_projects','dovec_projects','longitude'),
    ('20261229_dovec_projects','dovec_project_coords','seed_name'),
    ('20261229_dovec_projects','dovec_project_coords','latitude'),
    ('20261229_dovec_projects','dovec_project_coords','longitude'),
    ('20261229_dovec_projects','dovec_project_coords','project_id'),
    ('20261229_dovec_projects','dovec_project_coords','matched_at'),
    ('20261229_dovec_projects','dovec_project_coords','last_status'),
    -- Döveç privacy notice URLs (20261235): public marketing URLs read by app roles; red until it runs.
    ('20261235_dovec_privacy_url','dovec_settings','privacy_url_tr'),
    ('20261235_dovec_privacy_url','dovec_settings','privacy_url_en'),
    ('20261229_dovec_projects','dovec_leads','is_test'),
    ('20261229_dovec_projects','dovec_leads','id'),
    ('20261229_dovec_projects','dovec_leads','external_id'),
    ('20261229_dovec_projects','dovec_leads','user_id'),
    ('20261229_dovec_projects','dovec_leads','client_request_id'),
    ('20261229_dovec_projects','dovec_leads','payload_hash'),
    ('20261229_dovec_projects','dovec_leads','project_id'),
    ('20261229_dovec_projects','dovec_leads','project_name'),
    ('20261229_dovec_projects','dovec_leads','unit_type'),
    ('20261229_dovec_projects','dovec_leads','name'),
    ('20261229_dovec_projects','dovec_leads','phone'),
    ('20261229_dovec_projects','dovec_leads','email'),
    ('20261229_dovec_projects','dovec_leads','message'),
    ('20261229_dovec_projects','dovec_leads','language'),
    ('20261229_dovec_projects','dovec_leads','language_code'),
    ('20261229_dovec_projects','dovec_leads','consent'),
    ('20261229_dovec_projects','dovec_leads','consent_at'),
    ('20261229_dovec_projects','dovec_leads','consent_text_version'),
    ('20261229_dovec_projects','dovec_leads','status'),
    ('20261229_dovec_projects','dovec_leads','attempts'),
    ('20261229_dovec_projects','dovec_leads','last_http_status'),
    ('20261229_dovec_projects','dovec_leads','next_attempt_at'),
    ('20261229_dovec_projects','dovec_leads','sent_at'),
    ('20261229_dovec_projects','dovec_leads','created_at'),
    ('20261229_dovec_projects','dovec_leads','pii_wiped_at'),
    ('20261242_dovec_undelivered_notice','dovec_leads','send_live'),
    ('20261242_dovec_undelivered_notice','dovec_leads','undelivered_notified_at'),
    -- 20261241: when the status last changed (trigger-set, backfilled with created_at); registered ahead of the apply; red until it runs.
    ('20261241_dovec_health_watchdog','dovec_leads','status_changed_at'),
    ('20261241_dovec_health_watchdog','dovec_health_alert_state','condition'),
    ('20261241_dovec_health_watchdog','dovec_health_alert_state','last_red'),
    ('20261241_dovec_health_watchdog','dovec_health_alert_state','alerted_at'),
    ('20261241_dovec_health_watchdog','dovec_health_alert_state','last_failure_at'),
    -- 20261247: one-off closure date for a partner (admin sets today or clears it); registered ahead of the apply; red until it runs.
    ('20261247_eatery_hours','eatery_partners','closed_on')

  ) e(m,t,c)

  UNION ALL
  -- ── C. FUNCTIONS (existence by name; overloads collapse) ───────────────────
  SELECT 'C-function', e.m, e.o,
         CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                WHERE n.nspname='public' AND p.proname=e.o)
              THEN 'OK' ELSE 'MISSING' END
  FROM (VALUES
    -- Araç Kiralama (20261255): the admin firm / car functions (G + H tokens carry their grants), the service_role partner lookup and the three CHECK helpers; red until it runs.
    ('20261255_rental_firms','admin_rental_firms'),
    ('20261255_rental_firms','admin_rental_upsert_firm'),
    ('20261255_rental_firms','admin_rental_upsert_car'),
    ('20261255_rental_firms','admin_rental_remove_car'),
    ('20261255_rental_firms','admin_rental_set_approval'),
    ('20261255_rental_firms','admin_rental_set_live'),
    ('20261255_rental_firms','rental_partner_dealer'),
    ('20261255_rental_firms','rental_profile_i18n_valid'),
    ('20261255_rental_firms','rental_season_rates_valid'),
    ('20261255_rental_firms','rental_desk_languages_valid'),
    -- Araç Kiralama Slice 2 (20261256): the section launch stamp, promoted flag, reminder mark and billing view (G + H tokens carry their grants); red until it runs.
    ('20261256_rental_billing','admin_rental_mark_section_launched'),
    ('20261256_rental_billing','admin_rental_set_promoted'),
    ('20261256_rental_billing','admin_rental_mark_reminder_sent'),
    ('20261256_rental_billing','admin_rental_billing'),
    -- Araç Kiralama Slice 2 (20261257): the daily close (owner-only EXECUTE, H token) and the two admin functions (G + H tokens carry their grants); red until it runs.
    ('20261257_rental_monthly','rental_close_months'),
    ('20261257_rental_monthly','admin_rental_monthly'),
    ('20261257_rental_monthly','admin_rental_mark_month_sent'),
    -- Araç Kiralama Slice 2 (20261258): the admin QR issue function and the Worker-key-gated scan counter (G + H tokens carry their grants); red until it runs.
    ('20261258_rental_qr','admin_rental_issue_qr'),
    ('20261258_rental_qr','rental_qr_scan'),
    -- 20261227: the only write path on ad_house_daily; registered ahead of the apply; red until it runs.
    ('20261227_ad_house_daily','bump_house_ad_counter'),
    -- 20261252: the only write path on announcement_share_daily; registered ahead of the apply; red until it runs.
    ('20261252_announcement_share_daily','bump_announcement_stat'),
    -- Events social (20261260 / 20261261): the share bump, the 3+ count rule, the caller's own plans, the public event card and the listed-until helper (private.event_off_sale is private: the H token reads it); red until applied.
    ('20261260_event_share_daily','bump_event_stat'),
    ('20261261_event_going','event_going_count'),
    ('20261261_event_going','event_going_counts'),
    ('20261261_event_going','my_event_plans'),
    ('20261261_event_going','event_public_card'),
    ('20261261_event_going','event_listed_until'),
    -- 20261264: the admin's organiser-contact read (DEFINER, is_admin-gated) and the places guard that refuses a private photo going live; red until applied.
    ('20261264_events_photos_security','admin_event_organizers'),
    ('20261264_events_photos_security','places_guard_private_photos'),
    -- 20261266: the photo-change RPCs (DEFINER; request = the owner, approve / reject = admin only) and the lock trigger function; red until applied.
    ('20261266_place_photo_changes','request_place_photo_change'),
    ('20261266_place_photo_changes','approve_place_photo_change'),
    ('20261266_place_photo_changes','reject_place_photo_change'),
    ('20261266_place_photo_changes','places_guard_photo_lock'),
    -- 20261228: the cron's due-gate; service_role only, so there is deliberately NO G row (G lists authenticated EXECUTE) - the H token owns the grants.
    ('20261228_live_scores_ktff','ktff_sync_due'),
    -- 20261275: the two insert guards (trigger functions), the scored_at trigger function and the push gate (+ its testable twin); all owner / service_role only, so deliberately NO G row - the H token owns the grants. Red until applied.
    ('20261275_ktff_follow','ktff_team_follow_guard'),
    ('20261275_ktff_follow','ktff_match_follow_guard'),
    ('20261275_ktff_follow','set_ktff_scored_at'),
    ('20261275_ktff_follow','ktff_follow_due'),
    ('20261275_ktff_follow','ktff_follow_due_at'),
    -- 20261275: the team/league matcher and the run-detail setter; both owner / service_role only (H token owns the grants).
    ('20261275_ktff_follow','ktff_team_follow_matches'),
    ('20261275_ktff_follow','data_job_run_set_detail'),
    -- 20261283: the gate's no-token test; owner / service_role only (the H token owns the grants).
    ('20261283_ktff_follow_no_token','ktff_follow_skipped_no_token'),
    -- 20261273: the window half of ktff_sync_due for the Data jobs rule; owner only, so deliberately NO G row - the H token owns the grants. Red until applied.
    ('20261273_ktff_freshness','ktff_window_open'),
    -- 20261229 Döveç: the freshness helper inside the read policy, the two retention / erasure functions, the atomic enquiry-limit trigger function and the admin counts; red until applied.
    ('20261229_dovec_projects','dovec_feed_is_fresh'),
    ('20261229_dovec_projects','dovec_leads_forget_user'),
    ('20261229_dovec_projects','dovec_leads_wipe_pii'),
    ('20261229_dovec_projects','dovec_leads_enforce_limits'),
    ('20261229_dovec_projects','dovec_lead_counts'),
    ('20261229_dovec_projects','dovec_sync_coords'),
    ('20261229_dovec_projects','dovec_coord_status'),
    -- 20261231 Dovec read gate: the visibility helper inside the read policy and the private pin report; red until applied.
    ('20261231_dovec_read_gate','dovec_projects_visible'),
    ('20261231_dovec_read_gate','dovec_coord_report'),
    -- 20261242 Döveç undelivered notice: the notifier (cron, owner-only) and its text lookup; red until applied.
    ('20261242_dovec_undelivered_notice','dovec_notify_undelivered'),
    ('20261242_dovec_undelivered_notice','dovec_undelivered_text'),
    -- 20261243 Döveç forget one enquiry: the service-role-only wipe by reference; red until applied.
    ('20261243_dovec_lead_forget','dovec_lead_forget'),
    -- 20261244 Döveç forget needs the sender's e-mail: the three-argument function replaces it; red until applied.
    ('20261244_dovec_lead_forget_email','dovec_lead_forget'),
    -- 20261219: age_confirmed_at server stamp; registered ahead of the apply; red until it runs.
    ('20261219_age_confirmed_at','stamp_age_confirmed_at'),
    -- Duty push on TRNC local time (1103): registered ahead of the apply; red until it runs.
    ('1103_duty_push_famagusta','duty_push_due'),
    ('20261177_weekend_digest_schedule','weekend_digest_due'),
    ('1103_duty_push_famagusta','duty_thursday_closing_local'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','check_in_google'),
    ('1093_checkins_google_places','checkin_guard_person'),
    ('1093_checkins_google_places','checkin_write'),
    ('1093_checkins_google_places','get_google_place_pins'),
    ('1093_checkins_google_places','claim_google_places_call'),
    ('1093_checkins_google_places','purge_google_places_cache'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','check_in'),
    ('1092_checkins','get_checkin_feed'),
    ('1092_checkins','accept_checkin_notice'),
    ('1092_checkins','metres_between'),
    ('1092_checkins','guard_checkin_notice_columns'),
    ('0623_cross_user_notifications','insert_notification'),
    ('0628/0705_search_content','search_content'),
    ('0714_block_anonymous_writes','is_anonymous_session'),
    ('capture_3_functions','auto_hide_reported_content'),
    ('capture_3_functions','block_content_author'),
    ('capture_3_functions','check_question_limit'),
    ('capture_3_functions','check_report_rate_limit'),
    ('capture_3_functions','check_ugc_on_insert'),
    ('capture_3_functions','contains_blocked_term'),
    ('0925_moderation_normalization','normalize_for_moderation'),
    ('0926_moderation_rejection_log','blocked_term_hit'),
    ('0928_ugc_soft_delete','guard_owner_soft_delete'),
    ('0926_moderation_rejection_log','record_moderation_rejection'),
    ('capture_3_functions','delete_own_account'),
    ('capture_3_functions','ev_guard_write'),
    ('capture_3_functions','expire_job_postings'),
    ('capture_3_functions','get_my_role'),
    ('capture_3_functions','guard_moderation_columns'),
    ('capture_3_functions','guard_profile_ban_column'),
    ('capture_3_functions','handle_new_user'),
    ('capture_3_functions','hs_guard_insert'),
    ('capture_3_functions','hs_guard_owner_update'),
    ('capture_3_functions','is_admin'),
    ('capture_3_functions','is_customer_blocked'),
    ('capture_3_functions','jp_guard_insert'),
    ('capture_3_functions','jp_guard_owner_update'),
    ('capture_3_functions','my_provider_facility_ids'),
    ('capture_3_functions','tp_guard_write'),
    ('capture_3_functions','update_pharmacist_score'),
    ('0723_insurance_companies','ins_guard_write'),
    ('0719_create_facility_claim_rpc','create_facility_claim'),
    ('0725_grooming_directory','create_grooming_facility'),
    ('0725_grooming_directory','facilities_guard_insert'),
    ('0726_grooming_booking_lifecycle','grooming_notif_text'),
    ('0731_garages_directory','create_garage_facility'),
    ('0802_update_garage_facility','update_garage_facility'),
    ('0803_grooming_owner_edit','update_grooming_facility'),
    ('0803_facility_report_moderation','auto_hide_reported_content'),
    ('0807_facility_content_filter','contains_payment_solicitation'),
    ('0807_facility_content_filter','check_facility_content'),
    ('0808_facility_featured_tier','request_featured_facility'),
    ('0808/0809_facilities_guard_update','facilities_guard_update'),
    ('0809_featured_expiry_reminder','featured_notif_text'),
    ('0809_featured_expiry_reminder','process_featured_expiring'),
    ('0810_change_request_content_filter','check_change_request_content'),
    ('0813_notify_module_waitlist','module_notif_text'),
    ('0813_notify_module_waitlist','notify_module_waitlist'),
    ('0824_place_moderation','check_place_content'),
    ('0824_place_moderation','explore_category_counts'),
    ('0825_places_column_guards','places_guard_insert'),
    ('0825_places_column_guards','places_guard_update'),
    ('0826_place_claims','place_claims_guard_insert'),
    ('0826_place_claims','approve_place_claim'),
    ('0827_places_featured_tier','request_featured_place'),
    ('0829_place_resubmit','resubmit_place'),
    ('0904_accommodation_partner_feed','properties_touch_updated_at'),
    -- towing: hours validator is called from a CHECK, so if it goes missing every
    -- INSERT on towing_companies fails outright, not just the malformed ones.
    ('0905_towing_companies','towing_hours_valid'),
    ('0905_towing_companies','towing_touch_updated_at'),
    -- Search tokeniser. These three are not decoration: search_content calls all of them
    -- from every arm, so a missing one is a hard error on EVERY global search, for every
    -- user, signed in or not.
    ('0912_search_tokenised','search_fold'),
    ('0912_search_tokenised','search_all_tokens'),
    ('0912_search_tokenised','search_token_hits'),
    -- Provider/admin notifications. notify_facility_owner is the ONLY path that tells a
    -- provider a booking or question arrived; if it goes MISSING the client's rpc() call
    -- errors into a bare catch{} and providers go silent again, exactly as before 0923.
    ('0923_server_side_notifications','notify_owner_text'),
    ('0923_server_side_notifications','notify_facility_owner'),
    ('0923_server_side_notifications','notify_admins'),
    -- Profile gate. check_profile_name_content is the ONLY content filter profiles has
    -- ever had — before it, display_name and full_name were completely unfiltered, and
    -- display_name renders publicly on reviews. normalize_display_name computes the key
    -- the unique index is built on: if it goes MISSING the trigger raises on every
    -- profile write and the wizard cannot be completed by anyone.
    ('1001_profile_completion','normalize_display_name'),
    ('1001_profile_completion','is_reserved_display_name'),
    ('1001_profile_completion','check_profile_name_content'),
    ('1002_display_name_rpc','display_name_available'),
    -- Slice 4. get_student_list is the ONLY path by which one customer reads another
    -- customer's row; can_see_student_lists is the reciprocity rule slices 4-6 share.
    -- If either goes missing the student list fails closed (no rows), which is the safe
    -- direction — but it fails closed SILENTLY, so their existence is asserted here.
    ('1026_student_education','can_see_student_lists'),
    ('1026_student_education','get_student_list'),
    -- Slice 5's profile page. The SECOND surface on which one customer's data reaches
    -- another; if it goes missing the page fails closed (no rows), which is the safe
    -- direction — but silently, so its existence is asserted here.
    ('1028_student_profile','get_student_profile'),
    -- Slice 6. is_listed_student is the general form of the reciprocity rule and
    -- can_see_student_lists now DELEGATES to it, so its absence breaks slices 4, 5 AND 6
    -- at once. may_initiate_by_age is the age rule.
    ('1029_student_messaging','is_listed_student'),
    ('1029_student_messaging','may_initiate_by_age'),
    ('1029_student_messaging','start_conversation'),
    ('1029_student_messaging','send_message'),
    ('1029_student_messaging','accept_conversation'),
    ('1029_student_messaging','decline_conversation'),
    ('1029_student_messaging','leave_conversation'),
    ('1029_student_messaging','delete_message'),
    ('1029_student_messaging','block_user'),
    ('1029_student_messaging','list_conversations'),
    ('1029_student_messaging','notify_new_message'),
    ('1029_student_messaging','stamp_message_sender'),
    ('1029_student_messaging','enforce_message_age_rule'),
    ('1029_student_messaging','guard_message_immutable'),
    ('1029_student_messaging','touch_conversation'),
    -- The transition mirror. 20261027 drops it in the same transaction as the columns
    -- it reads; while profiles still HAS them, its absence means an old client's write
    -- never reaches student_education and the student list silently misses that user.
    -- The ONLY write path the app has on ad_banners: the client is never granted UPDATE on
    -- that table, so if this function is missing every view and tap counts ZERO — silently,
    -- and a silent zero reads as "nobody looks at the ads", which is a conclusion somebody
    -- would act on.
    ('1008_ad_banners','bump_ad_counter'),
    -- The CHECK behind student_task_i18n.steps. Missing = the CHECK cannot exist either.
    ('1017_student_tasks','student_task_steps_valid'),
    -- "An end year is not in the future." A trigger, not a CHECK (current_date is STABLE).
    ('1024_student_affiliation','check_profile_study_years'),
    -- 20261033. These two are not conveniences: they are the ONLY way the client can still
    -- reach data that reviews.customer_id used to carry, now that SELECT on it is revoked.
    -- If get_my_review goes missing, a user who has already reviewed a facility is shown the
    -- composer again and their second attempt is rejected by the partial unique index — an
    -- error with no explanation. If admin_content_author goes missing, no review report can
    -- be banned on, and the admin queue says the content no longer exists.
    ('1033_reviews_author_not_public','get_my_review'),
    ('1033_reviews_author_not_public','admin_content_author'),
    -- 1161. The only path from auth.users to the admin user-counts screen.
    ('1161_admin_user_counts','admin_user_counts'),
    ('1045_places_source','places_guard_source'),
    ('1155_places_official_visit','places_guard_official_visit'),
    -- 1050: the nightly purge behind the policy's "removed 30 days later". Not an RPC.
    ('1050_purge_soft_deleted_ugc','purge_soft_deleted_ugc'),
    ('1051_app_versions','purge_app_update_events'),
    -- 20261163: 90-day retention on oli_messages (the job is Q2) and the per-user insert rate guard.
    ('20261163_oli_messages','purge_oli_messages'),
    ('20261163_oli_messages','oli_messages_rate_guard'),
    -- Araçlar (20261165): listing guard, photo guard, renew RPC, nightly expiry.
    ('20261165_vehicles','vehicles_guard'),
    ('20261165_vehicles','vehicle_images_guard'),
    ('20261165_vehicles','renew_vehicle'),
    ('20261165_vehicles','expire_vehicles'),
    ('20261165_vehicles','my_vehicles'),
    -- Bandabuliya (20261183/84): registered ahead of the apply; red until it runs.
    ('20261183_marketplace_listings','i_am_adult'),
    ('20261183_marketplace_listings','marketplace_blocked_with'),
    ('20261183_marketplace_listings','guard_marketplace_notice_columns'),
    ('20261183_marketplace_listings','accept_marketplace_notice'),
    ('20261183_marketplace_listings','marketplace_listing_insert_guard'),
    ('20261183_marketplace_listings','marketplace_listing_update_guard'),
    ('20261183_marketplace_listings','delete_marketplace_listing'),
    ('20261183_marketplace_listings','renew_marketplace_listing'),
    ('20261183_marketplace_listings','admin_set_listing_hidden'),
    ('20261183_marketplace_listings','marketplace_seller_names'),
    ('20261183_marketplace_listings','marketplace_photo_insert_guard'),
    ('20261184_marketplace_messaging','send_listing_message'),
    ('20261184_marketplace_messaging','start_listing_conversation'),
    ('20261185_marketplace_maintenance','marketplace_maintenance'),
    ('20261185_marketplace_maintenance','marketplace_orphan_objects'),
    -- Bandabuliya terms gate (20261190): registered ahead of the apply; red until it runs.
    ('20261190_marketplace_terms','i_have_marketplace_terms'),
    -- Bandabuliya photo review reminder (20261196): the 5-minute job's function. Registered ahead of the apply; red until it runs.
    ('20261196_marketplace_photo_review_reminder','marketplace_photo_review_reminder'),
    -- 20261148: 12-month retention on partner_booking_requests (the job is Q2).
    ('20261148_partner_booking_requests_retention','purge_partner_booking_requests'),
    ('1052_purge_status_reporter','app_update_events_purge_status'),
    ('1056_route_medals','award_route_medal'),
    ('1056_route_medals','get_profile_route_badges'),
    ('1059_hotels','hotels_touch_updated_at'),
    ('1070_live_scores','matches_touch_updated_at'),
    ('1070_live_scores','is_score_editor'),
    ('1070_live_scores','claim_api_request'),
    ('1119_eatery_preview_read','is_previewer'),
    -- WhatsApp order proof (1125): registered ahead of the apply; red until it runs.
    ('20261125_eatery_orders','eatery_order_age_gate'),
    ('20261125_eatery_orders','create_eatery_order'),
    ('20261125_eatery_orders','verify_eatery_order'),
    -- Server-marked test orders (1132): registered ahead of the apply; red until it runs.
    ('20261132_eatery_orders_is_test','is_order_tester'),
    -- Per-dish options (1134): registered ahead of the apply; red until it runs.
    ('20261134_eatery_item_options','eatery_option_label_valid'),
    -- Order status (20261193 / 20261194): registered ahead of the apply; red until it runs.
    ('20261193_eatery_order_status','eatery_order_next_statuses'),
    ('20261193_eatery_order_status','eatery_order_can_manage'),
    ('20261193_eatery_order_status','my_eatery_orders'),
    ('20261193_eatery_order_status','eatery_order_subscribe'),
    ('20261194_eatery_order_status_partner','eatery_worker_key_ok'),
    ('20261194_eatery_order_status_partner','eatery_pin_generate'),
    ('20261194_eatery_order_status_partner','eatery_order_device_id'),
    ('20261194_eatery_order_status_partner','eatery_pin_issue'),
    ('20261194_eatery_order_status_partner','admin_set_eatery_partner_pin'),
    ('20261194_eatery_order_status_partner','eatery_order_push_text'),
    ('20261194_eatery_order_status_partner','eatery_partner_enrol'),
    ('20261194_eatery_order_status_partner','eatery_order_set_status'),
    -- 20261197: registered ahead of the apply; red until it runs.
    ('20261197_eatery_pin_attempts_reset','admin_reset_eatery_pin_attempts'),
    -- 20261198: registered ahead of the apply; red until it runs.
    ('20261198_eatery_order_status_slice3','eatery_partner_device_revoke'),
    -- 20261201: registered ahead of the apply; red until it runs.
    ('20261201_set_guest_push','set_guest_push'),
    -- 20261203: registered ahead of the apply; red until it runs. Its no-client-EXECUTE half is the 1203 H token.
    ('20261203_onboarding_events_retention','purge_onboarding_events'),
    -- 20261205: registered ahead of the apply; red until it runs. Grants and bodies are the 1205 H token's.
    ('20261205_data_jobs','data_jobs_overview'),
    ('20261205_data_jobs','admin_data_jobs'),
    ('20261205_data_jobs','record_data_job_run'),
    -- 20261210 / 20261211: registered ahead of the apply; red until it runs. Grants and bodies are the 1210 / 1211 H tokens'.
    ('20261210_data_jobs_switches','admin_set_data_job_paused'),
    ('20261210_data_jobs_switches','data_job_gate'),
    ('20261210_data_jobs_switches','data_job_paused'),
    ('20261211_data_jobs_watchdog','data_jobs_watchdog'),
    ('20261211_data_jobs_watchdog','data_jobs_watchdog_age'),
    ('20261250_daily_health_checks','data_job_check_spec'),
    ('20261250_daily_health_checks','data_job_checks_valid'),
    ('20261250_daily_health_checks','data_job_checks_text'),
    -- 20261253: the partner-name sanitizer (owner-only, pure); registered ahead of the apply; red until it runs. Grants: the 1253 H token.
    ('20261253_daily_health_item_names','data_job_item_name'),
    -- 20261251: the receipts cron's due-gate; service_role/owner only, so there is deliberately NO G row - the H token owns the grants.
    ('20261251_duty_push_receipts','duty_push_receipts_due'),
    -- 20261241 Döveç health watchdog and the status-stamp trigger function; registered ahead of the apply; red until it runs.
    ('20261241_dovec_health_watchdog','dovec_health_watchdog'),
    ('20261241_dovec_health_watchdog','dovec_leads_stamp_status'),
    -- 20261247 eatery hours: existence of all three; the grants (eatery_open_at has NO client EXECUTE) are the 1247 H tokens'; red until applied.
    ('20261247_eatery_hours','eatery_open_at'),
    ('20261247_eatery_hours','admin_set_eatery_hours'),
    ('20261247_eatery_hours','admin_set_eatery_closed_on'),
    -- Admin redesign slice 0 file b (20261270): the user / audit admin functions (G + H tokens carry their grants and gates); registered ahead of the apply; red until it runs.
    ('20261270_admin_users_audit_lock','admin_audit_recent'),
    ('20261270_admin_users_audit_lock','admin_find_users'),
    ('20261270_admin_users_audit_lock','admin_recent_signups'),
    ('20261270_admin_users_audit_lock','admin_user_card'),
    ('20261270_admin_users_audit_lock','admin_set_user_role'),
    ('20261270_admin_users_audit_lock','admin_set_user_blocked'),
    -- Admin redesign slice 0 file a (20261271): the partner kill switch functions (G + H tokens carry their grants and gates); registered ahead of the apply; red until it runs.
    ('20261271_admin_partner_switch','partner_switches'),
    ('20261271_admin_partner_switch','admin_partner_directory'),
    ('20261271_admin_partner_switch','admin_partner_listings'),
    ('20261271_admin_partner_switch','admin_set_partner_off'),
    ('20261271_admin_partner_switch','admin_undo_partner_off'),
    -- Admin redesign slice 0 file c (20261272): global search and atomic report moderation (G + H tokens carry their grants and gates); registered ahead of the apply; red until it runs.
    ('20261272_admin_search_moderation','admin_global_search'),
    ('20261272_admin_search_moderation','admin_moderate_report')
  ) e(m,o)

  UNION ALL
  -- ── D. TRIGGERS (existence by name) ────────────────────────────────────────
  SELECT 'D-trigger', e.m, e.o,
         CASE WHEN EXISTS (SELECT 1 FROM pg_trigger tg WHERE NOT tg.tgisinternal AND tg.tgname=e.o)
              THEN 'OK' ELSE 'MISSING' END
  FROM (VALUES
    -- 20261264: BEFORE INSERT OR UPDATE on places; a place is never active while one of its photos is still in place-submissions; red until applied.
    ('20261264_events_photos_security','places_guard_private_photos'),
    -- 20261266: BEFORE UPDATE only on places; refuses a non-admin session changing photos / cover of an active place (no INSERT: the 20261207 INSERT-trigger count is untouched); red until applied.
    ('20261266_place_photo_changes','places_guard_photo_lock'),
    -- Araç Kiralama (20261255): the write-once listing_start_date / partner_no guard on private.rental_firm_ops; red until it runs.
    ('20261255_rental_firms','rental_firm_ops_guard'),
    -- Araç Kiralama Slice 2 (20261257): the freeze on the monthly snapshots (row: UPDATE / DELETE, statement: TRUNCATE); red until it runs.
    ('20261257_rental_monthly','rental_snapshot_guard'),
    ('20261257_rental_monthly','rental_snapshot_no_truncate'),
    -- 20261219: age_confirmed_at server stamp; registered ahead of the apply; red until it runs.
    ('20261219_age_confirmed_at','profiles_age_confirmed_stamp'),
    -- 20261229 Döveç: wipes a deleted user's enquiry PII (AFTER DELETE on profiles) and the atomic enquiry limits (BEFORE INSERT on dovec_leads, advisory lock); registered ahead of the apply; red until it runs.
    ('20261229_dovec_projects','dovec_leads_forget_user'),
    ('20261229_dovec_projects','dovec_leads_rate_limit'),
    -- 20261241: stamps dovec_leads.status_changed_at (BEFORE INSERT OR UPDATE OF status); registered ahead of the apply; red until it runs.
    ('20261241_dovec_health_watchdog','dovec_leads_stamp_status'),
    -- Ask Oli chat history (20261163): registered ahead of the apply; red until it runs.
    ('20261163_oli_messages','oli_messages_rate_guard'),
    -- Araçlar (20261165/20261166): registered ahead of the apply; red until it runs.
    ('20261165_vehicles','vehicles_guard'),
    ('20261165_vehicles','vehicle_images_guard'),
    ('20261166_vehicles_moderation','guard_vehicle_moderation'),
    -- Bandabuliya (20261183): registered ahead of the apply; red until it runs.
    ('20261183_marketplace_listings','guard_marketplace_notice_columns'),
    ('20261183_marketplace_listings','mkt_10_insert_guard'),
    ('20261183_marketplace_listings','mkt_20_ugc_title'),
    ('20261183_marketplace_listings','mkt_21_ugc_description'),
    ('20261183_marketplace_listings','mkt_30_update_guard'),
    ('20261183_marketplace_listings','mkp_10_insert_guard'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','guard_checkin_notice_columns'),
    ('0701_rate_limits','enforce_question_limit'),
    ('capture_4/0712','enforce_report_rate_limit'),
    ('capture_4/0712','guard_profile_ban'),
    ('capture_4/0712','guard_review_moderation'),
    ('capture_4/0712','guard_question_moderation'),
    ('capture_4/0712','guard_answer_moderation'),
    ('0926_moderation_rejection_log','record_moderation_rejection'),
    ('0928_ugc_soft_delete','guard_review_soft_delete'),
    ('0928_ugc_soft_delete','guard_question_soft_delete'),
    ('capture_4/0712','check_review_content'),
    ('capture_4/0712','check_question_content'),
    ('capture_4/0712','check_answer_content'),
    ('capture_4/0712','auto_hide_on_report'),
    ('capture_4','ev_guard_write'),
    ('capture_4','hs_guard_insert'),
    ('capture_4','hs_guard_owner_update'),
    ('capture_4','jp_guard_insert'),
    ('capture_4','jp_guard_owner_update'),
    ('capture_4','tp_guard_write'),
    ('capture_4','on_auth_user_created'),
    ('capture_4','on_submission_status_change'),
    ('0723_insurance_companies','ins_guard_write'),
    ('0803_facility_report_moderation','guard_facility_moderation'),
    ('0807_facility_content_filter','check_facility_content'),
    ('0810_change_request_content_filter','check_change_request_content'),
    ('0719_claim_evidence_and_guard','claim_requests_guard_insert'),
    ('facilities_guard(0718→0809)','facilities_guard_update'),
    ('facilities_guard(0718→0731)','facilities_guard_insert'),
    ('0824_place_moderation','guard_place_moderation'),
    ('0824_place_moderation','check_place_content'),
    ('0825_places_column_guards','places_guard_insert'),
    ('0825_places_column_guards','places_guard_update'),
    ('0826_place_claims','place_claims_guard_insert'),
    ('0904_accommodation_partner_feed','properties_touch_updated_at'),
    ('0905_towing_companies','towing_touch_updated_at'),
    ('1001_profile_completion','check_profile_name_content'),
    -- Slice 6. The numeric prefixes ARE the firing order (triggers of a kind fire
    -- alphabetically); the 1029 H-token pins the whole sequence as one string, which is
    -- the only check that can see a rename that reorders them.
    ('1029_student_messaging','msg_10_stamp_sender'),
    ('1029_student_messaging','msg_20_age_rule'),
    ('1029_student_messaging','msg_30_ugc_screen'),
    ('1029_student_messaging','msg_40_immutable'),
    ('1029_student_messaging','msg_50_touch_conversation'),
    ('1045_places_source','places_guard_source'),
    ('1155_places_official_visit','places_guard_official_visit'),
    ('1059_hotels','hotels_touch_updated_at'),
    ('1070_live_scores','matches_touch_updated_at')
,
    -- 20261270: the provider lock (BEFORE UPDATE OF role, ugc_banned_until on profiles) and the audit scrub (AFTER DELETE on profiles); registered ahead of the apply; red until it runs.
    ('20261270_admin_users_audit_lock','guard_provider_profile'),
    ('20261270_admin_users_audit_lock','admin_audit_forget_user'),
    -- 20261271: the order guard on eatery_orders (BEFORE INSERT) and the admin scrub on profiles (AFTER DELETE); registered ahead of the apply; red until it runs.
    ('20261271_admin_partner_switch','eatery_orders_partner_off'),
    ('20261271_admin_partner_switch','partner_off_forget_user'),
    -- 20261278: the admin-role guard on profiles (BEFORE UPDATE OF role; the H token pins its shape, its INVOKER function and its order); registered ahead of the apply; red until it runs.
    ('20261278_admin_users_role_guard','guard_admin_role_change'),
    -- 20261279: the admin-profile delete guard on profiles (BEFORE DELETE; the H token pins its shape, its INVOKER function and that it sorts first); registered ahead of the apply; red until it runs.
    ('20261279_admin_profile_delete_guard','guard_admin_profile_delete'),
    -- 20261275: scored_at on ktff_fixtures (BEFORE INSERT OR UPDATE) and the two BEFORE INSERT guards on the follow tables; registered ahead of the apply; red until it runs.
    ('20261275_ktff_follow','set_ktff_scored_at'),
    ('20261275_ktff_follow','ktff_team_follow_guard'),
    ('20261275_ktff_follow','ktff_match_follow_guard')
  ) e(m,o)

  UNION ALL
  -- ── E. CHECK CONSTRAINTS (existence by name) ───────────────────────────────
  SELECT 'E-constraint', e.m, e.o,
         CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conname=e.o)
              THEN 'OK' ELSE 'MISSING' END
  FROM (VALUES
    -- Araç Kiralama (20261255): firm / car CHECKs, the vehicle_id CHECK, and private.rental_firm_ops's constraints (action CHECK keeps its 0910 name: the 20261255 H token owns the 16-action set); red until it runs.
    ('20261255_rental_firms','dealers_profile_i18n_check'),
    ('20261255_rental_firms','dealers_airport_fee_check'),
    ('20261255_rental_firms','dealers_desk_languages_check'),
    ('20261255_rental_firms','dealers_min_days_check'),
    ('20261255_rental_firms','dealers_min_age_check'),
    ('20261255_rental_firms','dealers_min_licence_years_check'),
    ('20261255_rental_firms','dealers_deposit_amount_check'),
    ('20261255_rental_firms','dealers_excess_amount_check'),
    ('20261255_rental_firms','dealers_currency_check'),
    ('20261255_rental_firms','dealers_payment_methods_check'),
    ('20261255_rental_firms','dealers_sort_rank_check'),
    ('20261255_rental_firms','dealers_demo_never_active'),
    ('20261255_rental_firms','vehicles_seats_check'),
    ('20261255_rental_firms','vehicles_season_rates_check'),
    ('20261255_rental_firms','contact_events_vehicle_id_check'),
    ('20261255_rental_firms','rental_firm_ops_pkey'),
    ('20261255_rental_firms','rental_firm_ops_dealer_fkey'),
    ('20261255_rental_firms','rental_firm_ops_partner_no_key'),
    ('20261255_rental_firms','rental_firm_ops_partner_no_check'),
    ('20261255_rental_firms','rental_firm_ops_kind_check'),
    ('20261255_rental_firms','rental_firm_ops_approval_check'),
    ('20261255_rental_firms','rental_firm_ops_notes_check'),
    ('20261255_rental_firms','rental_firm_ops_next_car_no_check'),
    -- Araç Kiralama Slice 2 (20261256): the one-row settings table and the promoted pair; red until it runs.
    ('20261256_rental_billing','rental_settings_pkey'),
    ('20261256_rental_billing','rental_settings_single_row_check'),
    ('20261256_rental_billing','rental_firm_ops_promoted_check'),
    -- Araç Kiralama Slice 2 (20261257): the frozen monthly snapshots' constraints; red until it runs.
    ('20261257_rental_monthly','rental_monthly_snapshots_pkey'),
    ('20261257_rental_monthly','rental_monthly_snapshots_dealer_fkey'),
    ('20261257_rental_monthly','rental_monthly_snapshots_month_check'),
    ('20261257_rental_monthly','rental_monthly_snapshots_counts_check'),
    ('20261257_rental_monthly','rental_monthly_snapshots_sent_check'),
    -- Araç Kiralama Slice 2 (20261258): the poster code's UNIQUE and format CHECK on private.rental_firm_ops; red until it runs.
    ('20261258_rental_qr','rental_firm_ops_qr_code_key'),
    ('20261258_rental_qr','rental_firm_ops_qr_code_check'),
    -- Institutions outside the TRNC (1095). The UNIQUE is per country: names repeat across
    -- countries (YÖK's Ankara Sosyal Bilimler shared our TRNC row …0017's name until 1101).
    ('1095_institutions_country','institutions_country_check'),
    ('1095_institutions_country','institutions_country_required_check'),
    ('1095_institutions_country','institutions_city_country_check'),
    ('1095_institutions_country','institutions_city_name_check'),
    ('1095_institutions_country','institutions_country_name_unique'),
    -- Ehliyet driving schools (1108): registered ahead of the apply; red until it runs.
    ('1108_driving_schools','driving_schools_pkey'),
    ('1108_driving_schools','driving_schools_name_check'),
    ('1108_driving_schools','driving_schools_logo_key_check'),
    ('1108_driving_schools','driving_schools_phones_check'),
    ('1108_driving_schools','driving_schools_whatsapp_check'),
    ('1108_driving_schools','driving_schools_instagram_url_check'),
    ('1108_driving_schools','driving_schools_facebook_url_check'),
    ('1108_driving_schools','driving_schools_email_check'),
    ('1108_driving_schools','driving_schools_licence_classes_check'),
    ('1108_driving_schools','driving_school_branches_pkey'),
    ('1108_driving_schools','driving_school_branches_school_id_fkey'),
    ('1108_driving_schools','driving_school_branches_school_region_key'),
    ('1108_driving_schools','driving_school_branches_region_check'),
    ('1108_driving_schools','driving_school_branches_coords_check'),
    ('1108_driving_schools','driving_school_branches_address_check'),
    ('1108_driving_schools','driving_school_branches_geocode_source_check'),
    ('1108_driving_schools','driving_school_branches_provenance_check'),
    -- Yeme-Icme eatery partners (1115): registered ahead of the apply; red until it runs.
    ('1115_eatery_partners','eatery_partners_pkey'),
    ('1115_eatery_partners','eatery_partners_slug_key'),
    ('1115_eatery_partners','eatery_partners_slug_check'),
    ('1115_eatery_partners','eatery_partners_name_check'),
    ('1115_eatery_partners','eatery_partners_category_check'),
    ('1115_eatery_partners','eatery_partners_phone_check'),
    ('1115_eatery_partners','eatery_partners_whatsapp_check'),
    ('1115_eatery_partners','eatery_partners_website_url_check'),
    ('1115_eatery_partners','eatery_partners_menu_url_check'),
    ('1115_eatery_partners','eatery_partners_maps_url_check'),
    ('1115_eatery_partners','eatery_partners_region_check'),
    ('1115_eatery_partners','eatery_partners_address_check'),
    ('1115_eatery_partners','eatery_partners_coords_check'),
    ('1115_eatery_partners','eatery_partners_geocode_source_check'),
    ('1115_eatery_partners','eatery_partners_provenance_check'),
    ('1115_eatery_partners','eatery_partners_opening_hours_check'),
    ('1115_eatery_partners','eatery_partners_logo_path_check'),
    ('1115_eatery_partners','eatery_partners_launch_complete_check'),
    ('1115_eatery_partners','eatery_menu_items_pkey'),
    ('1115_eatery_partners','eatery_menu_items_partner_id_fkey'),
    ('1115_eatery_partners','eatery_menu_items_section_check'),
    ('1115_eatery_partners','eatery_menu_items_name_check'),
    ('1115_eatery_partners','eatery_menu_items_description_check'),
    ('1115_eatery_partners','eatery_menu_items_price_check'),
    ('1115_eatery_partners','eatery_menu_items_currency_check'),
    ('1115_eatery_partners','eatery_photos_pkey'),
    ('1115_eatery_partners','eatery_photos_partner_id_fkey'),
    ('1115_eatery_partners','eatery_photos_kind_check'),
    ('1115_eatery_partners','eatery_photos_storage_path_check'),
    ('1115_eatery_partners','eatery_photos_size_check'),
    -- Yeme-Icme dish photos (1116): registered ahead of the apply; red until it runs.
    ('1116_eatery_dish_photos','eatery_menu_items_photo_path_check'),
    ('1116_eatery_dish_photos','eatery_menu_items_photo_size_check'),
    ('1116_eatery_dish_photos','eatery_menu_items_photo_size_needs_path_check'),
    ('1116_eatery_dish_photos','eatery_photos_partner_path_key'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items_role_check'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items_protein_check'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items_portion_check'),
    ('20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items_tags_check'),
    ('20261125_eatery_orders','eatery_orders_pkey'),
    ('20261125_eatery_orders','eatery_orders_code_key'),
    ('20261125_eatery_orders','eatery_orders_partner_id_fkey'),
    ('20261125_eatery_orders','eatery_orders_code_check'),
    ('20261125_eatery_orders','eatery_orders_lines_check'),
    ('20261125_eatery_orders','eatery_orders_total_check'),
    ('20261125_eatery_orders','eatery_orders_currency_check'),
    ('20261125_eatery_orders','eatery_orders_expires_check'),
    ('20261125_eatery_orders','eatery_orders_view_count_check'),
    ('20261125_eatery_orders','eatery_orders_client_id_check'),
    ('20261141_duty_push_runs','duty_push_runs_pkey'),
    ('20261141_duty_push_runs','duty_push_runs_outcome_check'),
    ('20261141_duty_push_runs','duty_push_runs_counts_check'),
    ('20261141_duty_push_runs','duty_push_runs_error_kinds_check'),
    ('20261141_duty_push_runs','duty_push_runs_finished_check'),
    ('20261142_duty_push_runs_partial_retries','duty_push_runs_retries_check'),
    ('20261251_duty_push_receipts','duty_push_runs_ticket_ids_check'),
    ('20261251_duty_push_receipts','duty_push_runs_receipt_counts_check'),
    ('20261251_duty_push_receipts','duty_push_runs_receipt_kinds_check'),
    ('20261251_duty_push_receipts','duty_push_runs_receipt_checked_check'),
    -- 20261143: partner_booking_requests.
    -- 20261163: oli_messages.
    ('20261163_oli_messages','oli_messages_pkey'),
    ('20261163_oli_messages','oli_messages_user_id_fkey'),
    ('20261163_oli_messages','oli_messages_role_check'),
    ('20261163_oli_messages','oli_messages_shape_check'),
    ('20261163_oli_messages','oli_messages_payload_check'),
    -- 20261205: data jobs; registered ahead of the apply; red until it runs.
    ('20261205_data_jobs','data_jobs_pkey'),
    ('20261205_data_jobs','data_jobs_key_check'),
    ('20261205_data_jobs','data_jobs_runner_check'),
    ('20261205_data_jobs','data_jobs_kind_check'),
    ('20261205_data_jobs','data_jobs_cron_jobnames_check'),
    ('20261205_data_jobs','data_jobs_schedule_note_check'),
    ('20261205_data_jobs','data_jobs_paused_switchable_check'),
    ('20261205_data_jobs','data_jobs_no_switch_retention_check'),
    ('20261205_data_jobs','data_jobs_expected_every_check'),
    ('20261205_data_jobs','data_job_runs_pkey'),
    ('20261205_data_jobs','data_job_runs_job_key_fkey'),
    ('20261205_data_jobs','data_job_runs_finished_check'),
    ('20261205_data_jobs','data_job_runs_outcome_check'),
    ('20261205_data_jobs','data_job_runs_error_class_check'),
    ('20261205_data_jobs','data_job_runs_source_check'),
    ('20261205_data_jobs','data_job_runs_run_ref_check'),
    -- 20261211: the watchdog state table; registered ahead of the apply; red until it runs.
    ('20261211_data_jobs_watchdog','data_jobs_alert_state_pkey'),
    ('20261211_data_jobs_watchdog','data_jobs_alert_state_job_key_fkey'),
    ('20261250_daily_health_checks','data_job_runs_checks_check'),
    ('20261250_daily_health_checks','data_job_check_labels_pkey'),
    ('20261250_daily_health_checks','data_job_check_labels_code_check'),
    ('20261250_daily_health_checks','data_job_check_labels_label_check'),
    ('20261253_daily_health_item_names','data_job_check_labels_label_item_check'),
    -- 20261241: the health watchdog state table; registered ahead of the apply; red until it runs.
    ('20261241_dovec_health_watchdog','dovec_health_alert_state_pkey'),
    ('20261241_dovec_health_watchdog','dovec_health_alert_state_condition_check'),
    -- 20261217: the admin-push ledger; no FK on admin_id on purpose (account deletion). Registered ahead of the apply; red until it runs.
    ('20261217_admin_push_sends','admin_push_sends_pkey'),
    ('20261217_admin_push_sends','admin_push_sends_kind_check'),
    ('20261217_admin_push_sends','admin_push_sends_error_kinds_check'),
    -- 20261165: Araçlar. Who owns a listing follows its source; prices follow intent; a source goes live only checked.
    ('20261165_vehicles','vehicles_ownership_check'),
    ('20261165_vehicles','vehicles_price_check'),
    ('20261189_vehicles_partner_empty_fields','vehicles_private_required_check'),
    ('20261165_vehicles','vehicles_status_check'),
    ('20261165_vehicles','vehicles_private_contact_check'),
    ('20261165_vehicles','vehicles_phone_check'),
    ('20261165_vehicles','vehicles_whatsapp_check'),
    ('20261165_vehicles','vehicles_currency_check'),
    ('20261165_vehicles','vehicles_external_key'),
    ('20261165_vehicles','vehicles_owner_id_fkey'),
    ('20261165_vehicles','vehicles_dealer_id_fkey'),
    ('20261165_vehicles','vehicles_source_site_fkey'),
    ('20261165_vehicles','vehicle_sources_checked_before_active'),
    ('20261165_vehicles','vehicle_images_path_check'),
    ('20261165_vehicles','vehicle_images_vehicle_id_fkey'),
    ('20261165_vehicles','dealers_slug_key'),
    -- 20261183/84: Bandabuliya. Bounds, vocabularies, the photo path shape, and a listing thread only on a listing.
    ('20261183_marketplace_listings','marketplace_listings_owner_id_fkey'),
    ('20261183_marketplace_listings','marketplace_listings_title_check'),
    ('20261183_marketplace_listings','marketplace_listings_description_check'),
    ('20261183_marketplace_listings','marketplace_listings_price_check'),
    ('20261183_marketplace_listings','marketplace_listings_category_check'),
    ('20261183_marketplace_listings','marketplace_listings_condition_check'),
    ('20261183_marketplace_listings','marketplace_listings_district_check'),
    ('20261183_marketplace_listings','marketplace_listings_status_check'),
    ('20261183_marketplace_listings','marketplace_listings_hidden_reason_check'),
    ('20261183_marketplace_listings','marketplace_photos_listing_id_fkey'),
    ('20261183_marketplace_listings','marketplace_photos_owner_id_fkey'),
    ('20261183_marketplace_listings','marketplace_photos_reviewed_by_fkey'),
    ('20261183_marketplace_listings','marketplace_photos_position_check'),
    ('20261183_marketplace_listings','marketplace_photos_status_check'),
    ('20261183_marketplace_listings','marketplace_photos_path_check'),
    ('20261183_marketplace_listings','marketplace_photos_reject_reason_check'),
    ('20261183_marketplace_listings','marketplace_photos_review_source_check'),
    ('20261183_marketplace_listings','marketplace_photos_storage_path_key'),
    ('20261196_marketplace_photo_review_reminder','marketplace_photo_reminder_state_pkey'),
    ('20261196_marketplace_photo_review_reminder','marketplace_photo_reminder_state_one_row'),
    ('20261184_marketplace_messaging','conversations_kind_check'),
    ('20261184_marketplace_messaging','conversations_listing_kind_check'),
    ('20261184_marketplace_messaging','conversations_listing_id_fkey'),
    -- 20261192: existence here; its ON DELETE SET NULL action is an H token.
    ('20261192_notifications_listing_id','notifications_listing_id_fkey'),
    ('20261143_partner_booking_requests','partner_booking_requests_pkey'),
    ('20261143_partner_booking_requests','partner_booking_requests_partner_check'),
    ('20261143_partner_booking_requests','partner_booking_requests_apartment_check'),
    ('20261143_partner_booking_requests','partner_booking_requests_dates_check'),
    ('20261143_partner_booking_requests','partner_booking_requests_stay_check'),
    ('20261143_partner_booking_requests','partner_booking_requests_guests_check'),
    -- Server-marked test orders (1132): registered ahead of the apply; red until it runs.
    ('20261132_eatery_orders_is_test','order_testers_pkey'),
    ('20261132_eatery_orders_is_test','order_testers_uid_sha256_check'),
    -- Per-dish options (1134): registered ahead of the apply; red until it runs.
    ('20261134_eatery_item_options','eatery_item_options_pkey'),
    ('20261134_eatery_item_options','eatery_item_options_item_id_fkey'),
    ('20261134_eatery_item_options','eatery_item_options_item_kind_message_key'),
    ('20261134_eatery_item_options','eatery_item_options_kind_check'),
    ('20261134_eatery_item_options','eatery_item_options_label_check'),
    ('20261134_eatery_item_options','eatery_item_options_message_check'),
    ('20261134_eatery_item_options','eatery_item_options_price_check'),
    ('20261134_eatery_item_options','eatery_item_options_max_qty_check'),
    ('20261134_eatery_item_options','eatery_item_options_remove_shape_check'),
    -- 20261144: its allowed set (whatsapp, phone; + website since 20261157) is an H token.
    ('20261144_eatery_order_method','eatery_partners_order_method_check'),
    -- Order status (20261193 / 20261194): registered ahead of the apply; red until it runs. Meanings are H tokens.
    ('20261193_eatery_order_status','eatery_orders_fulfilment_check'),
    ('20261193_eatery_order_status','eatery_orders_status_check'),
    ('20261193_eatery_order_status','eatery_orders_cancel_reason_check'),
    ('20261193_eatery_order_status','eatery_orders_cancel_pair_check'),
    ('20261193_eatery_order_status','eatery_orders_notify_token_check'),
    ('20261193_eatery_order_status','eatery_orders_notify_lang_check'),
    ('20261193_eatery_order_status','eatery_orders_notify_pair_check'),
    ('20261193_eatery_order_status','eatery_order_events_pkey'),
    ('20261193_eatery_order_status','eatery_order_events_order_id_fkey'),
    ('20261193_eatery_order_status','eatery_order_events_status_check'),
    ('20261193_eatery_order_status','eatery_order_events_cancel_reason_check'),
    ('20261193_eatery_order_status','eatery_order_events_cancel_pair_check'),
    ('20261194_eatery_order_status_partner','eatery_worker_key_hashes_pkey'),
    ('20261194_eatery_order_status_partner','eatery_worker_key_hashes_hash_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_pkey'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_partner_id_key'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_partner_id_fkey'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_scope_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_scope_partner_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_salt_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_pins_hash_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_pkey'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_token_key'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_partner_id_fkey'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_scope_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_scope_partner_check'),
    ('20261194_eatery_order_status_partner','eatery_partner_devices_hash_check'),
    ('20261194_eatery_order_status_partner','eatery_pin_attempts_pkey'),
    ('20261194_eatery_order_status_partner','eatery_pin_attempts_scope_check'),
    ('20261194_eatery_order_status_partner','eatery_pin_attempts_scope_partner_check'),
    -- 20261197: the reset log; RLS / privileges / index are the 1197 H token.
    ('20261197_eatery_pin_attempts_reset','eatery_pin_resets_pkey'),
    ('20261197_eatery_pin_attempts_reset','eatery_pin_resets_scope_check'),
    ('20261197_eatery_pin_attempts_reset','eatery_pin_resets_scope_partner_check'),
    -- 20261157: brand_color hex shape and item_id eatery-only; meanings are H tokens.
    ('20261157_eatery_order_website','eatery_partners_brand_color_check'),
    ('20261157_eatery_order_website','contact_events_item_id_check'),
    -- 20261159: URL-safe partner dish id.
    ('20261159_eatery_menu_items_partner_item_id','eatery_menu_items_partner_item_id_check'),
    -- 20261151: same expression as logo_path_check; equality with it is an H token.
    ('20261151_eatery_partners_banner_path','eatery_partners_banner_path_check'),
    -- Duyurular (1102): registered ahead of the apply; red until it runs.
    ('1102_duyurular','announcement_sources_pkey'),
    ('1102_duyurular','announcement_sources_key_key'),
    ('1102_duyurular','announcement_sources_key_check'),
    ('1102_duyurular','announcement_sources_url_check'),
    ('1102_duyurular','announcement_sources_type_check'),
    ('1102_duyurular','announcement_sources_category_check'),
    ('1102_duyurular','announcement_sources_region_check'),
    ('1102_duyurular','announcement_sources_filter_mode_check'),
    ('1102_duyurular','announcement_sources_numbers_check'),
    ('1102_duyurular','announcement_sources_error_check'),
    ('1102_duyurular','announcements_pkey'),
    ('1102_duyurular','announcements_source_id_fkey'),
    ('1102_duyurular','announcements_official_url_key'),
    ('1102_duyurular','announcements_url_check'),
    ('1102_duyurular','announcements_text_check'),
    ('1102_duyurular','announcements_category_check'),
    ('1102_duyurular','announcements_region_check'),
    ('1102_duyurular','announcements_kind_check'),
    ('1102_duyurular','announcements_deadline_check'),
    ('1102_duyurular','announcements_expiry_check'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','checkins_one_place'),
    ('1093_checkins_google_places','checkins_google_place_id_shape'),
    ('1093_checkins_google_places','google_place_pins_id_shape'),
    ('1093_checkins_google_places','google_places_usage_kind_check'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','checkins_pkey'),
    ('1092_checkins','checkins_one_per_day'),
    ('1092_checkins','checkins_user_id_fkey'),
    ('1092_checkins','checkins_place_id_fkey'),
    ('0731_garages_directory','facilities_type_check'),
    ('0731_garages_directory','facilities_service_types_values_check'),
    ('0804_grooming_multi_category','facilities_service_types_type_check'),
    ('0725_grooming_directory','facilities_category_check'),
    -- NB: facilities_grooming_category_check is intentionally DROPPED by
    -- 0804_grooming_multi_category (grooming moved to service_types[]; grooming rows
    -- now have category=NULL). Its absence is correct — do NOT re-add it.
    ('0805_facilities_city','facilities_city_check'),
    ('0911_facilities_public_health','facilities_sector_check'),
    ('0911_facilities_public_health','facilities_public_facility_type_check'),
    ('0911_facilities_public_health','facilities_public_type_sector_check'),
    ('0911_facilities_public_health','facilities_tier_check'),
    ('0911_facilities_public_health','facilities_public_tier_required_check'),
    ('0911_facilities_public_health','facilities_parent_not_self_check'),
    ('0911_facilities_public_health','facilities_parent_facility_id_fkey'),
    -- Registered 2026-09-02. These two shipped with 20260919 and were never listed
    -- here, so DROPPING either was invisible to every section of this report — the
    -- coords_need_provenance token below covers its own two constraints and says
    -- nothing about these. The H-tokens further down assert their CONTENT; these two
    -- rows assert they exist at all.
    ('0919_facilities_geocode_provenance','facilities_geocode_source_check'),
    ('0919_facilities_geocode_provenance','facilities_geocode_tier_check'),
    ('0724_events_category','events_category_check'),
    -- reviews_customer_facility_unique was REMOVED here by 0928: it is no longer a
    -- constraint but a PARTIAL UNIQUE INDEX, and its absence as a constraint is
    -- asserted in H. Listing it here would report MISSING forever.
    ('capture_2','facilities_status_check'),
    ('capture_2','facilities_membership_tier_check'),
    ('0719_fix_signup','profiles_role_check'),
    ('0803_facility_report_moderation','content_reports_content_type_check'),
    ('0723_insurance_companies','insurance_companies_status_check'),
    ('0812_module_waitlist','module_waitlist_module_check'),
    ('0822_places_consolidation','places_category_check'),
    ('0822_places_consolidation','places_region_check'),
    ('0822_places_consolidation','places_status_check'),
    ('0822_places_consolidation','places_access_type_check'),
    ('0826_place_claims','place_claims_status_check'),
    ('0830_events_gisekibris_import','events_description_i18n_check'),
    -- ── Slice 1. The XOR is a SECURITY control: props_select_public treats
    --    source IS NOT NULL as a bypass of the agent-subscription paywall, and
    --    this constraint is the only thing stopping an agent setting source on
    --    their own row to buy it. If this reads MISSING, that bypass is OPEN.
    ('0904_accommodation_partner_feed','properties_source_agent_xor_check'),
    ('0904_accommodation_partner_feed','properties_deed_type_check'),
    ('0904_accommodation_partner_feed','properties_deposit_currency_check'),
    ('0904_accommodation_partner_feed','properties_amenities_shape_check'),
    ('0904_accommodation_partner_feed','properties_structure_range_check'),
    ('0904_accommodation_partner_feed','properties_location_precision_check'),
    -- Coordinates may not exist without a declared precision. This is what makes an
    -- 'area' centroid safe to store: no row can carry coordinates whose
    -- trustworthiness is unstated. If MISSING, approximate pins read as exact.
    ('0904_accommodation_partner_feed','properties_coords_precision_check'),
    -- Forces every FEED row to declare 'area'. Without it a partner row that omits
    -- location_precision inherits the 'exact' DEFAULT and lands as trustworthy.
    ('0904_accommodation_partner_feed','properties_feed_precision_check'),
    -- UNIQUE: correctness. The ON CONFLICT arbiter for the partner-feed upsert;
    -- a partial index cannot serve that role (the 20260830 lesson).
    ('0904_accommodation_partner_feed','properties_external_id_unique'),
    -- ── towing (0905). The region/domain checks are the load-bearing ones: they are
    --    what keeps the seven canonical region keys and the TWO vehicle classes from
    --    drifting away from constants/regions.js and the coverage-map polygon keys.
    ('0905_towing_companies','towing_slug_check'),
    ('0905_towing_companies','towing_base_region_check'),
    ('0905_towing_companies','towing_coverage_regions_check'),
    -- A firm that does not cover its own base region is invisible where it lives.
    ('0905_towing_companies','towing_base_in_coverage_check'),
    ('0905_towing_companies','towing_vehicle_classes_check'),
    ('0905_towing_companies','towing_services_check'),
    ('0905_towing_companies','towing_starting_price_check'),
    ('0905_towing_companies','towing_opening_hours_check'),
    -- UNIQUE: correctness. slug is the stable external handle for a firm.
    ('0905_towing_companies','towing_companies_slug_key'),
    -- contact_events. These CHECKs are not an anti-attacker measure — they catch typos
    -- in OUR OWN call sites. Without the action one, 'whatsApp' inserts happily and a
    -- firm's contacts split across two values that never add up, so the figure quoted
    -- to that firm is quietly too low forever.
    ('0910_contact_events','contact_events_module_check'),
    ('0910_contact_events','contact_events_action_check'),
    ('0910_contact_events','contact_events_region_check'),
    -- home_strip_pin (1007). home_strip_pin_kind_check is the one that matters most:
    -- it is the structural reason a DUTY PHARMACY can never enter the strip's ladder.
    -- Duty has a permanent row of its own precisely because anything in a ladder can
    -- be outranked, and the row somebody opens this app for at 2am must never be the
    -- one that lost. shape_check keeps a sponsored link from wearing an editorial
    -- card's clothes; sponsor_check is the disclosure half.
    ('1007_home_strip_pin','home_strip_pin_kind_check'),
    ('1007_home_strip_pin','home_strip_pin_shape_check'),
    ('1007_home_strip_pin','home_strip_pin_sponsor_check'),
    ('1007_home_strip_pin','home_strip_pin_window_check'),
    ('1007_home_strip_pin','home_strip_pin_link_scheme_check'),
    -- ── Profile gate. profiles_completion_requires_fields_check is the one that makes
    --    profile_completed_at MEAN something: without it the flag can be set on an empty
    --    row and the gate is decoration a modified client walks straight past.
    ('1001_profile_completion','profiles_region_check'),
    ('1001_profile_completion','profiles_resident_status_check'),
    ('1001_profile_completion','profiles_student_level_check'),
    ('1001_profile_completion','profiles_student_level_coupling_check'),
    ('1001_profile_completion','profiles_display_preference_check'),
    ('1001_profile_completion','profiles_display_name_length_check'),
    ('1001_profile_completion','profiles_dob_range_check'),
    ('1001_profile_completion','profiles_age_ineligible_no_dob_check'),
    ('1001_profile_completion','profiles_nationality_code_check'),
    ('1001_profile_completion','profiles_schema_version_check'),
    ('1001_profile_completion','profiles_completion_requires_fields_check'),
    -- ⚠ RETIRED 2026-10-08 by 20261095: institutions_name_unique (dropped; names are unique
    --   per country now — institutions_country_name_unique, 1095 above, owns that).
    ('1001_profile_completion','institutions_city_check'),
    -- ad_banners (1008). destination_check is the load-bearing one: EXACTLY one of
    -- link_url / route, so a paid banner can carry neither two destinations nor none.
    -- Zero is as much a defect as two — a banner that renders, is charged for and does
    -- nothing when tapped reads to the advertiser as the app being broken, and nothing
    -- in the app would report it. route_check is the second half of the permanent
    -- exclusion list: it stops a banner being pointed INTO duty, emergency or health,
    -- which would monetise those surfaces at one remove. The FIRST half cannot live in
    -- the database at all — a slot id constrains what an admin may TYPE, never where a
    -- component is MOUNTED — and is scripts/check-ad-placement.mjs.
    -- ad_banners_slot_check was RETIRED by 1009, which drops the constraint and the
    -- `slot` column with it. Deleted rather than left to go red: a token for a dropped
    -- object sits MISSING forever against a database that is exactly right, and this
    -- file already records twice what one known-stale row does to the reader's
    -- attention — the next real MISSING gets skimmed with it. Nothing of its own is
    -- worth keeping: the 1009 H-token 'ad_banners.slot is dropped' owns the transition,
    -- and it asserts the stronger thing (that the old scheme is GONE, not merely that
    -- the constraint once existed).
    ('1008_ad_banners','ad_banners_destination_check'),
    ('1008_ad_banners','ad_banners_route_check'),
    ('1008_ad_banners','ad_banners_link_scheme_check'),
    ('1008_ad_banners','ad_banners_image_scheme_check'),
    ('1008_ad_banners','ad_banners_window_check'),
    ('1008_ad_banners','ad_banners_advertiser_check'),
    ('1008_ad_banners','ad_banners_counts_check'),
    -- 1009. position_check is the vocabulary; module_fkey is what makes adding a module
    -- a data change instead of a migration. The FK is ON DELETE RESTRICT on purpose:
    -- deleting a module out from under a live campaign must fail loudly rather than
    -- silently delete somebody's paid banner.
    ('1009_ad_position_module','ad_banners_position_check'),
    ('1009_ad_position_module','ad_banners_module_fkey'),
    -- 1010. The vocabulary CHECK and the base-inside-coverage CHECK are ONE change:
    -- without the second, a row can be registered in one district and serve only
    -- another, and the directory lists it under neither in a way anyone predicts.
    ('1010_hs_coverage','home_services_coverage_districts_check'),
    ('1010_hs_coverage','home_services_base_in_coverage_check'),
    -- Student Hub tasks (1017). slug_unique is correctness, not tidiness: the slug is the
    -- device-side progress key, so two rows sharing one would share every student's ticks.
    ('1017_student_tasks','student_tasks_slug_unique'),
    ('1017_student_tasks','student_tasks_slug_check'),
    ('1017_student_tasks','student_tasks_icon_check'),
    ('1017_student_tasks','student_tasks_link_scheme_check'),
    ('1017_student_tasks','student_task_i18n_lang_check'),
    ('1017_student_tasks','student_task_i18n_title_check'),
    ('1017_student_tasks','student_task_i18n_steps_check'),
    ('1017_student_tasks','student_task_i18n_documents_check'),
    ('1017_student_tasks','student_task_i18n_link_scheme_check'),
    -- 1024. Names only here — the H-token below is what tells a null-safe body from one
    -- that passes on UNKNOWN, which a name cannot.
    ('1024_student_affiliation','subjects_slug_unique'),
    ('1024_student_affiliation','subjects_slug_check'),
    ('1024_student_affiliation','subject_i18n_lang_check'),
    ('1024_student_affiliation','subject_i18n_name_check'),
    ('1024_student_affiliation','institutions_website_url_scheme_check'),
    ('1026_student_education','student_education_level_check'),
    ('1026_student_education','student_education_user_inst_level_key'),
    ('1026_student_education','student_education_start_year_range_check'),
    ('1026_student_education','student_education_end_year_range_check'),
    ('1026_student_education','student_education_years_order_check')
    ,('1029_student_messaging','conversations_not_self'),
    ('1029_student_messaging','conversations_not_both'),
    ('1029_student_messaging','conversations_closed_pair'),
    ('1029_student_messaging','conversation_attempts_outcome_check'),
    ('1029_student_messaging','messages_body_check'),
    ('1044_apple_refresh_tokens','apple_refresh_tokens_pkey'),
    ('1044_apple_refresh_tokens','apple_refresh_tokens_user_id_fkey'),
    -- places provenance (1045). The UNIQUE is registered here only (it is a constraint);
    -- a plain UNIQUE is what PostgREST's ON CONFLICT (source, source_id) can infer.
    ('1045_places_source','places_source_pair_check'),
    ('1045_places_source','places_source_source_id_key'),
    ('1155_places_official_visit','places_official_visit_shape'),
    -- walking routes (1048). The FK delete ACTIONS are asserted in H, not here: a name survives CASCADE.
    ('1048_walking_routes','walking_routes_pkey'),
    ('1048_walking_routes','walking_routes_region_check'),
    ('1048_walking_routes','walking_routes_name_check'),
    ('1048_walking_routes','walking_routes_km_check'),
    ('1048_walking_routes','walking_routes_source_pair_check'),
    ('1048_walking_routes','walking_routes_source_source_id_key'),
    ('1048_walking_routes','walking_route_stops_pkey'),
    ('1048_walking_routes','walking_route_stops_route_place_key'),
    ('1048_walking_routes','walking_route_stops_route_id_fkey'),
    ('1048_walking_routes','walking_route_stops_place_id_fkey'),
    ('1048_walking_routes','walking_route_stops_position_check'),
    ('1048_walking_routes','walking_route_stops_leg_check'),
    ('1049_walking_legs','walking_legs_pkey'),
    ('1049_walking_legs','walking_legs_from_place_id_fkey'),
    ('1049_walking_legs','walking_legs_to_place_id_fkey'),
    ('1049_walking_legs','walking_legs_not_self_check'),
    ('1049_walking_legs','walking_legs_path_check'),
    ('1049_walking_legs','walking_legs_metres_check'),
    ('1049_walking_legs','walking_legs_seconds_check'),
    ('1049_walking_legs','walking_legs_source_check'),
    -- 1051. The three format/order CHECKs are not decoration: compareVersions() returns NULL
    -- for an unparseable string and every caller treats NULL as "no popup", so a seed typo
    -- would disable the feature silently. These make it fail at the SQL editor instead.
    ('1051_app_versions','app_versions_pkey'),
    ('1051_app_versions','app_versions_platform_check'),
    ('1051_app_versions','app_versions_latest_format_check'),
    ('1051_app_versions','app_versions_min_format_check'),
    ('1051_app_versions','app_versions_order_check'),
    ('1051_app_versions','app_update_events_pkey'),
    ('1051_app_versions','app_update_events_tier_check'),
    ('1051_app_versions','app_update_events_platform_check'),
    ('1051_app_versions','app_update_events_runtime_len_check'),
    ('1056_route_medals','route_medals_pkey'),
    ('1056_route_medals','route_medals_user_id_fkey'),
    ('1056_route_medals','route_medals_route_id_fkey'),
    -- 1059. external_id_key is CORRECTNESS: the importer's ON CONFLICT arbiter. A plain UNIQUE,
    -- never a partial index (the 20260830 lesson). The vocabularies are asserted as exact sets in H.
    ('1059_hotels','hotels_pkey'),
    ('1059_hotels','hotels_external_id_key'),
    ('1059_hotels','hotels_external_id_check'),
    ('1059_hotels','hotels_source_check'),
    ('1059_hotels','hotels_kitob_class_check'),
    ('1059_hotels','hotels_region_check'),
    ('1059_hotels','hotels_name_check'),
    ('1059_hotels','hotels_kitob_member_check'),
    ('1059_hotels','hotels_link_scheme_check'),
    ('1059_hotels','hotels_coords_check'),
    -- 1060. Names only; the H tokens assert what each one permits.
    ('1060_hotels_geocode_provenance','hotels_geocode_source_check'),
    ('1060_hotels_geocode_provenance','hotels_geocode_tier_check'),
    ('1060_hotels_geocode_provenance','hotels_geocode_corroboration_check'),
    ('1060_hotels_geocode_provenance','hotels_coords_provenance_check'),
    -- 1061. The UNIQUE is correctness: two hotels matched to one Place is a wrong match.
    ('1061_hotels_places_crosscheck','hotels_google_place_id_check'),
    ('1061_hotels_places_crosscheck','hotels_google_place_id_key'),
    -- 1062. A Google pin (known risk) must stay traceable: place id + tier 2.
    ('1062_hotels_google_places','hotels_google_places_traceable_check'),
    -- 1063. The H tokens assert what each permits.
    ('1063_hotels_kitob_guide','hotels_photo_source_check'),
    ('1063_hotels_kitob_guide','hotels_description_i18n_check'),
    ('1063_hotels_kitob_guide','hotels_kitob_page_url_check'),
    -- 1064. The H token asserts the cover-first rule.
    ('1064_hotels_gallery','hotels_gallery_check'),
    -- 1065. The H token asserts the NULL-safe two-way rule.
    ('1065_hotels_commons_credit','hotels_photo_credit_check'),
    -- 1066. Its allow-list token lands after the apply, written from prod's own rendering.
    ('1066_notification_type','notifications_type_check'),
    -- 1070. api_quota_log_cap_check is the quota's SECOND fence (claim_api_request is the first).
    ('1070_live_scores','leagues_source_check'),
    ('1070_live_scores','leagues_sport_check'),
    ('1070_live_scores','teams_source_check'),
    ('1070_live_scores','teams_sport_check'),
    ('1070_live_scores','matches_source_check'),
    ('1070_live_scores','matches_status_check'),
    ('1070_live_scores','matches_sport_check'),
    ('1070_live_scores','matches_teams_check'),
    ('1070_live_scores','matches_league_fkey'),
    ('1070_live_scores','matches_home_team_fkey'),
    ('1070_live_scores','matches_away_team_fkey'),
    ('1070_live_scores','match_events_type_check'),
    ('1070_live_scores','match_events_side_check'),
    ('1070_live_scores','f1_races_status_check'),
    ('1070_live_scores','f1_standings_kind_check'),
    ('1070_live_scores','api_quota_log_cap_check'),
    ('1070_live_scores','api_quota_log_sport_check'),
    ('1070_live_scores','live_sync_state_sport_check'),
    ('1070_live_scores','matches_external_key'),
    ('1070_live_scores','match_events_dedupe_key'),
    ('1070_live_scores','leagues_id_sport_key'),
    ('1070_live_scores','teams_id_sport_key'),
    ('1071_live_scores_followup','teams_source_logo_check'),
    ('1071_live_scores_followup','f1_races_session_type_check'),
    ('1071_live_scores_followup','f1_races_api_race_id_key'),
    ('1077_live_scores_international','leagues_name_i18n_check'),
    -- 1083. The H token asserts what it permits.
    ('1083_hotels_hotelrunner','hotels_hotelrunner_url_check'),
    -- 1087. A foreign key, registered here for existence; its ON DELETE action is an H token.
    ('1087_notifications_conversation_id','notifications_conversation_id_fkey'),
    -- 1112. Its allowed set (nine full language names) is an H token.
    ('1112_contact_events_connectivity','contact_events_lang_check'),
    -- 1113. The slug set and the policy are H tokens.
    ('1113_connectivity_links','connectivity_links_pkey'),
    ('1113_connectivity_links','connectivity_links_operator_id_fkey'),
    ('1113_connectivity_links','connectivity_links_operator_slug_key'),
    ('1113_connectivity_links','connectivity_links_slug_check'),
    ('1113_connectivity_links','connectivity_links_url_check'),
    -- 1129. Its key format is an H token.
    ('1129_connectivity_logo_key','connectivity_operators_logo_key_check'),
    -- 20261202. The event list and the policy that repeats it are the 1202 H token (the three start_choice_* values: 1204).
    ('20261202_onboarding_events','onboarding_events_pkey'),
    ('20261202_onboarding_events','onboarding_events_event_check'),
    ('20261202_onboarding_events','onboarding_events_platform_check'),
    ('20261202_onboarding_events','onboarding_events_runtime_len_check'),
    -- 20261227. The position vocabulary is also asserted by the H token; the FK is what ties a row to a real module.
    ('20261227_ad_house_daily','ad_house_daily_pkey'),
    ('20261227_ad_house_daily','ad_house_daily_position_check'),
    ('20261227_ad_house_daily','ad_house_daily_module_fkey'),
    ('20261227_ad_house_daily','ad_house_daily_counts_check'),
    -- 20261252. The event vocabulary is also asserted by the H token. No foreign key by design (history survives a deletion): the H token asserts that too.
    ('20261252_announcement_share_daily','announcement_share_daily_pkey'),
    ('20261252_announcement_share_daily','announcement_share_daily_event_check'),
    ('20261252_announcement_share_daily','announcement_share_daily_n_check'),
    -- Events social (20261260 / 20261261): keys, CHECKs and the cascading foreign keys (event_share_daily has NONE, by design: its H token asserts that); red until applied.
    ('20261260_event_share_daily','event_share_daily_pkey'),
    ('20261260_event_share_daily','event_share_daily_event_check'),
    ('20261260_event_share_daily','event_share_daily_n_check'),
    ('20261261_event_going','event_going_pkey'),
    ('20261261_event_going','event_going_user_id_fkey'),
    ('20261261_event_going','event_going_event_id_fkey'),
    ('20261261_event_going','event_reminder_sends_pkey'),
    ('20261261_event_going','event_reminder_sends_kind_check'),
    ('20261261_event_going','event_reminder_sends_user_id_fkey'),
    ('20261261_event_going','event_reminder_sends_event_id_fkey'),
    ('20261261_event_going','event_reminder_runs_pkey'),
    ('20261261_event_going','event_reminder_runs_outcome_check'),
    -- 20261266: place_photo_changes keys, the 5-photo CHECK and the two cascading foreign keys (the H token asserts the definitions); red until applied.
    ('20261266_place_photo_changes','place_photo_changes_pkey'),
    ('20261266_place_photo_changes','place_photo_changes_place_id_key'),
    ('20261266_place_photo_changes','place_photo_changes_photos_check'),
    ('20261266_place_photo_changes','place_photo_changes_new_lengths_check'),
    ('20261266_place_photo_changes','place_photo_changes_place_id_fkey'),
    ('20261266_place_photo_changes','place_photo_changes_submitted_by_fkey'),
    ('20261261_event_going','event_reminder_runs_counts_check'),
    ('20261261_event_going','event_reminder_runs_error_kinds_check'),
    ('20261261_event_going','event_reminder_runs_finished_check'),
    -- 20261228. The logo CHECKs are what keep a non-bucket URL out of a column the app renders; the endpoint CHECK bounds the sync-state keys.
    ('20261228_live_scores_ktff','ktff_leagues_pkey'),
    ('20261228_live_scores_ktff','ktff_leagues_id_check'),
    ('20261228_live_scores_ktff','ktff_leagues_legend_check'),
    ('20261228_live_scores_ktff','ktff_leagues_logo_check'),
    ('20261228_live_scores_ktff','ktff_leagues_source_logo_check'),
    ('20261228_live_scores_ktff','ktff_standings_pkey'),
    ('20261228_live_scores_ktff','ktff_standings_league_fkey'),
    ('20261228_live_scores_ktff','ktff_standings_logo_check'),
    ('20261228_live_scores_ktff','ktff_standings_source_logo_check'),
    ('20261228_live_scores_ktff','ktff_standings_marker_color_check'),
    ('20261228_live_scores_ktff','ktff_standings_marker_text_color_check'),
    ('20261228_live_scores_ktff','ktff_fixtures_pkey'),
    ('20261228_live_scores_ktff','ktff_fixtures_league_fkey'),
    ('20261228_live_scores_ktff','ktff_fixtures_home_logo_check'),
    ('20261228_live_scores_ktff','ktff_fixtures_away_logo_check'),
    ('20261228_live_scores_ktff','ktff_fixtures_home_source_logo_check'),
    ('20261228_live_scores_ktff','ktff_fixtures_away_source_logo_check'),
    ('20261228_live_scores_ktff','ktff_sync_state_pkey'),
    ('20261228_live_scores_ktff','ktff_sync_state_endpoint_check'),
    ('20261228_live_scores_ktff','ktff_sync_state_fail_count_check'),
    ('20261228_live_scores_ktff','ktff_logo_failures_pkey'),
    ('20261228_live_scores_ktff','ktff_logo_failures_source_check'),
    ('20261228_live_scores_ktff','ktff_logo_failures_count_check'),
    -- Canlı Skor follow (20261275): keys, CHECKs and the four cascading foreign keys to auth.users (the H token asserts they all cascade); red until applied.
    ('20261275_ktff_follow','ktff_team_follows_pkey'),
    ('20261275_ktff_follow','ktff_team_follows_user_id_fkey'),
    ('20261275_ktff_follow','ktff_team_follows_team_name_check'),
    ('20261275_ktff_follow','ktff_match_follows_pkey'),
    ('20261275_ktff_follow','ktff_match_follows_user_id_fkey'),
    ('20261275_ktff_follow','ktff_follow_settings_pkey'),
    ('20261275_ktff_follow','ktff_follow_settings_user_id_fkey'),
    ('20261275_ktff_follow','ktff_follow_sends_pkey'),
    ('20261275_ktff_follow','ktff_follow_sends_user_id_fkey'),
    ('20261275_ktff_follow','ktff_follow_sends_kind_check'),
    ('20261275_ktff_follow','ktff_follow_sends_shape_check'),
    ('20261275_ktff_follow','ktff_follow_runs_pkey'),
    ('20261275_ktff_follow','ktff_follow_runs_outcome_check'),
    ('20261275_ktff_follow','ktff_follow_runs_counts_check'),
    ('20261275_ktff_follow','ktff_follow_runs_error_kinds_check'),
    ('20261275_ktff_follow','ktff_follow_runs_finished_check'),
    ('20261275_ktff_follow','data_job_runs_detail_check'),
    -- 20261283: the marker table's key, cascading foreign key and kind CHECK (the H token asserts the cascade); red until applied.
    ('20261283_ktff_follow_no_token','ktff_follow_no_token_pkey'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token_user_id_fkey'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token_kind_check'),
    -- 20261283: the two CHECKs of the match-only token (the H token reads their definitions); red until applied.
    ('20261283_ktff_follow_no_token','ktff_follow_settings_push_token_check'),
    ('20261283_ktff_follow_no_token','ktff_follow_settings_push_lang_check'),
    -- Döveç projects (20261229): registered ahead of the apply; red until it runs. dovec_leads has exactly ONE foreign key (to dovec_projects), none on user_id: the H token owns that.
    ('20261229_dovec_projects','dovec_settings_pkey'),
    ('20261229_dovec_projects','dovec_settings_single_row'),
    ('20261229_dovec_projects','dovec_settings_whatsapp_check'),
    ('20261229_dovec_projects','dovec_settings_status_check'),
    ('20261229_dovec_projects','dovec_settings_detail_check'),
    ('20261229_dovec_projects','dovec_projects_pkey'),
    ('20261229_dovec_projects','dovec_projects_id_check'),
    ('20261229_dovec_projects','dovec_projects_name_check'),
    ('20261229_dovec_projects','dovec_projects_city_check'),
    ('20261229_dovec_projects','dovec_projects_status_check'),
    ('20261229_dovec_projects','dovec_projects_delivery_check'),
    ('20261229_dovec_projects','dovec_projects_price_check'),
    ('20261229_dovec_projects','dovec_projects_currency_check'),
    ('20261229_dovec_projects','dovec_projects_units_check'),
    ('20261229_dovec_projects','dovec_projects_unit_types_check'),
    ('20261229_dovec_projects','dovec_projects_gallery_check'),
    ('20261229_dovec_projects','dovec_projects_cover_check'),
    ('20261229_dovec_projects','dovec_projects_website_check'),
    ('20261229_dovec_projects','dovec_projects_delisted_check'),
    ('20261229_dovec_projects','dovec_projects_entity_uuid_key'),
    ('20261229_dovec_projects','dovec_leads_pkey'),
    ('20261229_dovec_projects','dovec_leads_external_id_key'),
    ('20261229_dovec_projects','dovec_leads_request_key'),
    ('20261229_dovec_projects','dovec_leads_project_fkey'),
    ('20261229_dovec_projects','dovec_leads_external_id_check'),
    ('20261229_dovec_projects','dovec_leads_hash_check'),
    ('20261229_dovec_projects','dovec_leads_consent_check'),
    ('20261229_dovec_projects','dovec_leads_consent_version_check'),
    ('20261229_dovec_projects','dovec_leads_status_check'),
    ('20261229_dovec_projects','dovec_leads_language_check'),
    ('20261229_dovec_projects','dovec_leads_language_code_check'),
    ('20261229_dovec_projects','dovec_leads_attempts_check'),
    ('20261229_dovec_projects','dovec_leads_http_check'),
    ('20261229_dovec_projects','dovec_leads_name_check'),
    ('20261229_dovec_projects','dovec_leads_phone_check'),
    ('20261229_dovec_projects','dovec_leads_email_check'),
    ('20261229_dovec_projects','dovec_leads_message_check'),
    ('20261229_dovec_projects','dovec_leads_unit_type_check'),
    ('20261229_dovec_projects','dovec_leads_pii_wiped_check'),
    ('20261229_dovec_projects','dovec_leads_project_check'),
    ('20261229_dovec_projects','dovec_projects_coords_check'),
    ('20261229_dovec_projects','dovec_project_coords_pkey'),
    ('20261229_dovec_projects','dovec_project_coords_project_key'),
    ('20261229_dovec_projects','dovec_project_coords_project_fkey'),
    ('20261229_dovec_projects','dovec_project_coords_name_check'),
    ('20261229_dovec_projects','dovec_project_coords_range_check'),
    ('20261229_dovec_projects','dovec_project_coords_status_check'),
    ('20261229_dovec_projects','dovec_project_coords_matched_check'),
    ('20261235_dovec_privacy_url','dovec_settings_privacy_url_tr_check'),
    ('20261235_dovec_privacy_url','dovec_settings_privacy_url_en_check')

  ) e(m,o)

  UNION ALL
  -- ── F. INDEXES (perf + the double-booking UNIQUE correctness guard) ────────
  SELECT 'F-index', e.m, e.o,
         CASE WHEN EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname=e.o)
              THEN 'OK' ELSE 'MISSING' END
  FROM (VALUES
    -- KTFF fixtures (20261228): the week picker and the due-gate's match window.
    ('20261228_live_scores_ktff','ktff_fixtures_league_week_idx'),
    ('20261228_live_scores_ktff','ktff_fixtures_kickoff_idx'),
    -- Canlı Skor follow (20261275): the team lookups of the gate / sender, the scored_at window and the purge clocks; red until applied.
    ('20261275_ktff_follow','ktff_fixtures_home_team_idx'),
    ('20261275_ktff_follow','ktff_fixtures_away_team_idx'),
    ('20261275_ktff_follow','ktff_fixtures_scored_at_idx'),
    ('20261275_ktff_follow','ktff_team_follows_team_idx'),
    ('20261275_ktff_follow','ktff_match_follows_match_idx'),
    ('20261275_ktff_follow','ktff_follow_sends_sent_idx'),
    ('20261275_ktff_follow','ktff_follow_runs_started_idx'),
    ('20261283_ktff_follow_no_token','ktff_follow_no_token_noted_idx'),
    -- 20261266: the primary key and the one-pending-change-per-place UNIQUE index (correctness: a second pending change for a place must be impossible); red until applied.
    ('20261266_place_photo_changes','place_photo_changes_pkey'),
    ('20261266_place_photo_changes','place_photo_changes_place_id_key'),
    -- Events social (20261261): the per-event lookups behind the count and the cascade; red until applied.
    ('20261261_event_going','event_going_event_idx'),
    ('20261261_event_going','event_reminder_sends_event_idx'),
    -- Döveç projects (20261229): the list, a user's rate-limit window, the retention sweep and the retry gate.
    ('20261229_dovec_projects','dovec_projects_listed_idx'),
    ('20261229_dovec_projects','dovec_leads_user_created_idx'),
    ('20261229_dovec_projects','dovec_leads_created_idx'),
    ('20261229_dovec_projects','dovec_leads_due_idx'),
    ('20261229_dovec_projects','dovec_leads_one_test_idx'),
    -- Ask Oli chat history (20261163): one user's thread, newest first.
    ('20261163_oli_messages','oli_messages_user_created_idx'),
    -- Araçlar (20261165): the browse list, an owner's listings, a dealer page, the expiry job, photo order.
    ('20261165_vehicles','vehicles_browse_idx'),
    ('20261165_vehicles','vehicles_owner_idx'),
    ('20261165_vehicles','vehicles_dealer_idx'),
    ('20261165_vehicles','vehicles_expiry_idx'),
    ('20261186_vehicles_dealer_import','vehicles_dealer_external_key'),
    ('20261165_vehicles','vehicle_images_vehicle_idx'),
    -- Bandabuliya (20261183/84): browse, an owner's listings, photo order + the review queue, one live thread per listing.
    ('20261183_marketplace_listings','marketplace_listings_browse_idx'),
    ('20261183_marketplace_listings','marketplace_listings_owner_idx'),
    ('20261183_marketplace_listings','marketplace_photos_live_position'),
    ('20261183_marketplace_listings','marketplace_photos_queue_idx'),
    ('20261184_marketplace_messaging','conversations_one_live_per_listing'),
    ('20261184_marketplace_messaging','conversations_listing_idx'),
    -- 20261192: partial (listing_id IS NOT NULL); serves the FK's lookup when the nightly purge deletes listings.
    ('20261192_notifications_listing_id','notifications_listing_id_idx'),
    ('1095_institutions_country','institutions_country_idx'),
    -- Ehliyet driving schools (1108): registered ahead of the apply; red until it runs.
    ('1108_driving_schools','driving_school_branches_school_idx'),
    -- Yeme-Icme eatery partners (1115): registered ahead of the apply; red until it runs.
    ('1115_eatery_partners','eatery_menu_items_partner_idx'),
    -- 20261159: one partner never maps two dishes to one of its ids (partial: NULLs free).
    ('20261159_eatery_menu_items_partner_item_id','eatery_menu_items_partner_item_id_uniq'),
    ('1115_eatery_partners','eatery_photos_partner_idx'),
    ('20261125_eatery_orders','eatery_orders_created_by_created_at_idx'),
    ('20261125_eatery_orders','eatery_orders_partner_created_at_idx'),
    ('20261125_eatery_orders','eatery_orders_created_at_idx'),
    ('20261125_eatery_orders','eatery_orders_guest_partner_idx'),
    -- Per-dish options (1134): registered ahead of the apply; red until it runs.
    ('20261134_eatery_item_options','eatery_item_options_item_idx'),
    -- Order status (20261193): the event log by order.
    ('20261193_eatery_order_status','eatery_order_events_order_id_idx'),
    -- Duyurular (1102): registered ahead of the apply; red until it runs.
    ('1102_duyurular','announcements_list_idx'),
    ('1102_duyurular','announcements_deadline_idx'),
    ('1102_duyurular','announcements_title_key_idx'),
    ('1102_duyurular','announcements_source_idx'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','checkins_one_per_day_google'),
    ('1093_checkins_google_places','checkins_google_feed_idx'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','checkins_feed_idx'),
    ('1092_checkins','checkins_place_feed_idx'),
    ('1092_checkins','checkins_user_recent_idx'),
    ('0702_job_postings','job_postings_owner_idx'),
    ('0702_job_postings','job_postings_board_idx'),
    ('0712_ugc_moderation','content_reports_pending_idx'),
    ('0712_ugc_moderation','content_reports_content_idx'),
    ('0712_ugc_moderation','reviews_customer_id_idx'),
    ('0723_insurance_companies','idx_insurance_companies_owner_id'),
    ('0719_add_missing_indexes','idx_facilities_provider_id'),
    ('0911_facilities_public_health','idx_facilities_parent_facility_id'),
    ('0719_add_missing_indexes','idx_claim_requests_facility_id'),
    ('0719_add_missing_indexes','idx_claim_requests_requester_id'),
    ('0719_add_missing_indexes','idx_facility_change_requests_facility_id'),
    ('0719_add_missing_indexes','idx_facility_change_requests_provider_id'),
    ('0719_add_missing_indexes','idx_reviews_facility_id'),
    ('0719_add_missing_indexes','idx_questions_facility_id'),
    ('0719_add_missing_indexes','idx_questions_customer_id'),
    ('0719_add_missing_indexes','idx_answers_question_id'),
    ('0719_add_missing_indexes','idx_quiz_submissions_customer_id'),
    ('0719_add_missing_indexes','idx_quiz_submissions_assigned_facility_id'),
    ('0719_add_missing_indexes','idx_notifications_user_id'),
    ('0719_add_missing_indexes','idx_duty_schedule_facility_id'),
    ('0719_add_missing_indexes','idx_home_services_owner_id'),
    ('0719_add_missing_indexes','idx_events_organizer_id'),
    ('0822_places_consolidation','idx_places_status'),
    ('0822_places_consolidation','idx_places_region'),
    ('0822_places_consolidation','idx_places_category'),
    ('0822_places_consolidation','idx_places_provider'),
    ('0822_places_consolidation','idx_places_submitted_by'),
    ('0826_place_claims','idx_place_claims_place_id'),
    ('0826_place_claims','idx_place_claims_requester_id'),
    -- UNIQUE: correctness. Replaces the partial index events_external_id_key
    -- (never registered here), which ON CONFLICT could not infer.
    ('0830_events_gisekibris_import','events_external_id_unique'),
    -- ── Slice 1. Four only; every other Slice 3 filter column was argued down
    --    for lack of evidence of use — see the migration header.
    ('0904_accommodation_partner_feed','properties_browse_idx'),
    ('0904_accommodation_partner_feed','property_images_property_id_idx'),
    -- UNIQUE: correctness — at most one primary image per property.
    ('0904_accommodation_partner_feed','property_images_primary_unique'),
    -- towing: ONE index by design. vehicle_classes is a two-value domain and can
    -- never be selective, so it deliberately has none — see the migration header.
    ('0905_towing_companies','idx_towing_companies_coverage'),
    -- contact_events: taps for one firm over a date range — the only query that runs,
    -- and what contact_events_monthly groups by.
    ('0910_contact_events','idx_contact_events_module_entity_time'),
    ('0923_server_side_notifications','idx_push_log_sent_at'),
    ('0923_server_side_notifications','idx_push_log_user_kind'),
    -- UNIQUE: correctness. display_name renders publicly on reviews, so a duplicate is
    -- an impersonation vector. See the H-token below for the half that matters more:
    -- that it is built on the NORMALIZED column and not the raw string.
    ('1001_profile_completion','profiles_display_name_norm_uniq'),
    ('1026_student_education','student_education_one_open_per_user'),
    ('1026_student_education','idx_student_education_listed'),
    -- ► conversations_one_live_per_pair is PARTIAL, and the partial-ness is the design.
    --   A plain UNIQUE(pair_lo,pair_hi) would make LEAVING a conversation into a
    --   permanent, invisible, mutual block: the settled row would occupy the pair's only
    --   slot forever. Same shape and reasoning as student_education_one_open_per_user.
    ('1029_student_messaging','conversations_one_live_per_pair'),
    ('1029_student_messaging','conversations_pair_idx'),
    ('1029_student_messaging','messages_conversation_idx'),
    ('1029_student_messaging','conversation_attempts_rate_idx'),
    -- home_strip_pin (1007). The PARTIAL UNIQUE is the load-bearing one: rank 1 of
    -- the Home strip asks for "the pin for today", singular, and without this two
    -- active rows on one date make that answer depend on row order — a bug that
    -- surfaces only on the day somebody double-books.
    ('1007_home_strip_pin','home_strip_pin_one_per_day'),
    ('1007_home_strip_pin','idx_home_strip_pin_active_pool'),
    -- ad_banners (1008). Perf only, and deliberately NOT unique: several ads may be live
    -- for one slot at once and the newest wins by ORDER BY, so a takeover can be sold
    -- over a standing placement without a gap where the slot is empty. The tie-break's
    -- correctness lives in the client's ORDER BY, not in this index.
    -- 1009 REPLACED idx_ad_banners_slot_live with the position/module form. The old
    -- name is deliberately NOT registered here any more: a token for a dropped index
    -- would sit red forever against a database that is exactly right, and this file
    -- already records twice what a known-stale row does to the reader's attention.
    ('1009_ad_position_module','idx_ad_banners_position_module_live'),
    -- 1048: the RESTRICT check on a places delete looks stops up by place_id.
    ('1048_walking_routes','idx_walking_route_stops_place_id'),
    -- 1049: the CASCADE on a places delete looks legs up by to_place_id (the PK covers from).
    ('1049_walking_legs','idx_walking_legs_to_place_id'),
    ('1051_app_versions','idx_app_update_events_created_at'),
    ('20261141_duty_push_runs','idx_duty_push_runs_started_at'),
    ('1070_live_scores','matches_kickoff_idx'),
    ('1070_live_scores','matches_league_idx'),
    ('1070_live_scores','api_request_log_at_idx'),
    ('1071_live_scores_followup','f1_races_race_at_idx'),
    -- 1087: partial (conversation_id IS NOT NULL); serves the FK's lookup on a conversation delete.
    ('1087_notifications_conversation_id','notifications_conversation_id_idx'),
    -- 20261203: serves the 90-day purge of onboarding_events (the 1051 shape). Registered ahead of the apply.
    ('20261203_onboarding_events_retention','idx_onboarding_events_created_at'),
    -- 20261205: serves 'last run of a job' and the 90-day purge. Registered ahead of the apply.
    ('20261205_data_jobs','idx_data_job_runs_job_started')

  ) e(m,o)

  UNION ALL
  -- ── G. RPC EXECUTE grants to `authenticated` (function exists but app can't
  --       call it = silent gap the client sees as a permission error) ─────────
  SELECT 'G-grant', e.m, e.o||'()→authenticated EXECUTE',
         CASE WHEN EXISTS (
                SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
                LEFT JOIN pg_roles r ON r.oid=a.grantee
                WHERE n.nspname='public' AND p.proname=e.o
                  AND a.privilege_type='EXECUTE' AND r.rolname='authenticated')
              THEN 'OK' ELSE 'CHECK (no explicit grant)' END
  FROM (VALUES
    -- Araç Kiralama (20261255): the six admin functions are EXECUTE for authenticated only (the gate inside refuses non-admins; the H token asserts anon / PUBLIC / service_role have none); red until it runs.
    ('20261255_rental_firms','admin_rental_firms'),
    ('20261255_rental_firms','admin_rental_upsert_firm'),
    ('20261255_rental_firms','admin_rental_upsert_car'),
    ('20261255_rental_firms','admin_rental_remove_car'),
    ('20261255_rental_firms','admin_rental_set_approval'),
    ('20261255_rental_firms','admin_rental_set_live'),
    -- Araç Kiralama Slice 2 (20261256): the four new admin functions, EXECUTE for authenticated only (H token asserts anon / PUBLIC / service_role have none); red until it runs.
    ('20261256_rental_billing','admin_rental_mark_section_launched'),
    ('20261256_rental_billing','admin_rental_set_promoted'),
    ('20261256_rental_billing','admin_rental_mark_reminder_sent'),
    ('20261256_rental_billing','admin_rental_billing'),
    -- Araç Kiralama Slice 2 (20261257): the monthly read and the sent stamp, EXECUTE for authenticated only (H token asserts anon / PUBLIC / service_role have none); red until it runs.
    ('20261257_rental_monthly','admin_rental_monthly'),
    ('20261257_rental_monthly','admin_rental_mark_month_sent'),
    -- Araç Kiralama Slice 2 (20261258): both functions are granted to authenticated (the scan also to anon; the H token asserts the exact grants); red until it runs.
    ('20261258_rental_qr','admin_rental_issue_qr'),
    ('20261258_rental_qr','rental_qr_scan'),
    -- Döveç projects (20261229): the freshness helper (anon + authenticated, H token) and the admin counts (authenticated only, H token); registered ahead of the apply; red until it runs.
    ('20261229_dovec_projects','dovec_feed_is_fresh'),
    ('20261229_dovec_projects','dovec_lead_counts'),
    -- Dovec read gate (20261231): the visibility helper (anon + authenticated + service_role, H token); dovec_coord_report has NO app grant, so no G row (its H token owns that); red until it runs.
    ('20261231_dovec_read_gate','dovec_projects_visible'),
    -- House banner counters (20261227): EXECUTE also reaches anon (H token); registered ahead of the apply; red until it runs.
    ('20261227_ad_house_daily','bump_house_ad_counter'),
    -- Duyuru share counter (20261252): EXECUTE also reaches anon (H token); registered ahead of the apply; red until it runs.
    ('20261252_announcement_share_daily','bump_announcement_stat'),
    -- Events social (20261260 / 20261261): EXECUTE for authenticated; four of the five also reach anon and my_event_plans does not (H tokens); red until applied.
    ('20261260_event_share_daily','bump_event_stat'),
    ('20261261_event_going','event_going_count'),
    ('20261261_event_going','event_going_counts'),
    ('20261261_event_going','my_event_plans'),
    ('20261261_event_going','event_public_card'),
    -- 20261264: admin_event_organizers is EXECUTE for authenticated only, anon and PUBLIC revoked by name (H token); red until applied.
    ('20261264_events_photos_security','admin_event_organizers'),
    -- 20261266: the three photo-change RPCs are EXECUTE for authenticated (anon and PUBLIC revoked by name; the H token asserts that); red until applied.
    ('20261266_place_photo_changes','request_place_photo_change'),
    ('20261266_place_photo_changes','approve_place_photo_change'),
    ('20261266_place_photo_changes','reject_place_photo_change'),
    -- Check-ins at Google places (1093): registered ahead of the apply; red until it runs.
    ('1093_checkins_google_places','get_google_place_pins'),
    -- Araçlar renew + my listings (20261165): registered ahead of the apply; red until it runs.
    ('20261165_vehicles','renew_vehicle'),
    ('20261165_vehicles','my_vehicles'),
    -- Bandabuliya (20261183/84): registered ahead of the apply; red until it runs. send_listing_message is
    -- DELIBERATELY ABSENT: send_message routes to it, and it is revoked from every client role.
    ('20261183_marketplace_listings','i_am_adult'),
    ('20261183_marketplace_listings','marketplace_blocked_with'),
    ('20261183_marketplace_listings','accept_marketplace_notice'),
    ('20261183_marketplace_listings','delete_marketplace_listing'),
    ('20261183_marketplace_listings','renew_marketplace_listing'),
    ('20261183_marketplace_listings','admin_set_listing_hidden'),
    ('20261183_marketplace_listings','marketplace_seller_names'),
    ('20261184_marketplace_messaging','start_listing_conversation'),
    ('20261190_marketplace_terms','i_have_marketplace_terms'),
    -- Check-ins (1092): registered ahead of the apply; red until it runs.
    ('1092_checkins','check_in'),
    ('1092_checkins','get_checkin_feed'),
    ('1092_checkins','accept_checkin_notice'),
    ('0731_garages_directory','create_garage_facility'),
    ('0802_update_garage_facility','update_garage_facility'),
    ('0725_grooming_directory','create_grooming_facility'),
    ('0803_grooming_owner_edit','update_grooming_facility'),
    ('0719_create_facility_claim_rpc','create_facility_claim'),
    ('0813_notify_module_waitlist','notify_module_waitlist'),
    ('0824_place_moderation','explore_category_counts'),  -- also GRANTed to anon (public tile counts)
    ('0826_place_claims','approve_place_claim'),
    ('0829_place_resubmit','resubmit_place'),
    -- search_content is SECURITY INVOKER, so a signed-out visitor's call is permission-
    -- checked against these three too. Without the grants the RPC exists and every
    -- search returns a permission error, with nothing in the app to explain it.
    ('0912_search_tokenised','search_fold'),
    ('0912_search_tokenised','search_all_tokens'),
    ('0912_search_tokenised','search_token_hits'),
    -- Without these grants the functions exist and every booking/question notification
    -- fails with a permission error the client swallows — indistinguishable from the
    -- silent failure 0923 exists to end.
    ('0923_server_side_notifications','notify_facility_owner'),
    ('0923_server_side_notifications','notify_admins'),
    -- The ONE new RPC. Without the grant it exists and every keystroke in the wizard's
    -- display-name field returns a permission error the user cannot act on — inside a
    -- hard block, on the step people abandon on.
    ('1002_display_name_rpc','display_name_available'),
    -- Slice 4. Without the grant the student list returns a permission error to every
    -- opted-in user, which the client cannot tell apart from an empty list.
    ('1026_student_education','can_see_student_lists'),
    ('1026_student_education','get_student_list'),
    -- Without the grant the profile page returns a permission error to every opted-in
    -- user, which the client cannot tell apart from a profile that is simply gone.
    ('1028_student_profile','get_student_profile'),
    -- Slice 6. Without these the messaging screens return a permission error the client
    -- cannot distinguish from an empty inbox. notify_new_message is DELIBERATELY ABSENT:
    -- it is revoked from every client role, and a push sender anyone can call is a push
    -- sender anyone can aim. The 1029 H-token asserts that revocation positively.
    ('1029_student_messaging','start_conversation'),
    ('1029_student_messaging','send_message'),
    ('1029_student_messaging','accept_conversation'),
    ('1029_student_messaging','decline_conversation'),
    ('1029_student_messaging','leave_conversation'),
    ('1029_student_messaging','delete_message'),
    ('1029_student_messaging','block_user'),
    ('1029_student_messaging','list_conversations'),
    -- bump_ad_counter is ALSO granted to anon, which this section does not check — the app
    -- signs in anonymously on launch, so a render landing before that completes runs as
    -- true `anon`. The migration's own DO block asserts BOTH grants via
    -- has_function_privilege(); this row covers the `authenticated` half every other RPC
    -- here is measured on.
    ('1008_ad_banners','bump_ad_counter'),
    -- 20261033. Without these grants the functions exist and every call returns a
    -- permission error: the review composer shows itself to someone who already reviewed,
    -- and the admin queue cannot resolve an author to ban. Both replaced a plain column
    -- read, so the failure looks like the app forgetting something rather than a 42501.
    ('1033_reviews_author_not_public','get_my_review'),
    ('1033_reviews_author_not_public','admin_content_author'),
    -- 1161. Missing = the admin user-counts screen shows an error and no numbers.
    ('1161_admin_user_counts','admin_user_counts'),
    -- 1056. Without these the medal is never saved and other students never see a badge;
    -- both would read as "nobody has walked a route".
    ('1056_route_medals','award_route_medal'),
    ('1056_route_medals','get_profile_route_badges'),
    -- 1070. Without it the editor button never shows (the app asks is_score_editor()).
    ('1070_live_scores','is_score_editor'),
    -- 1119. Without it every signed-in read of the three eatery tables fails (the preview policy calls it).
    ('1119_eatery_preview_read','is_previewer'),
    -- 1125. The app calls create_eatery_order as a signed-in user (guests included); verify is the partner page's.
    ('20261125_eatery_orders','create_eatery_order'),
    ('20261125_eatery_orders','verify_eatery_order'),
    -- 1193 / 1194. Missing = the order-status screens cannot load / subscribe; the Worker cannot enrol a phone or change a status; no PIN can be issued.
    ('20261193_eatery_order_status','my_eatery_orders'),
    ('20261193_eatery_order_status','eatery_order_subscribe'),
    ('20261194_eatery_order_status_partner','admin_set_eatery_partner_pin'),
    ('20261194_eatery_order_status_partner','eatery_partner_enrol'),
    ('20261194_eatery_order_status_partner','eatery_order_set_status'),
    -- 1197. Missing = the admin "clear lock" button answers a permission error.
    ('20261197_eatery_pin_attempts_reset','admin_reset_eatery_pin_attempts'),
    -- 1198. Missing = "Bu cihazı unut" still clears the cookie but the phone keeps its slot of the 5-device cap.
    ('20261198_eatery_order_status_slice3','eatery_partner_device_revoke'),
    -- 1201. Missing = a guest's "Allow notifications" saves nothing (the role includes every guest; the body refuses non-guests).
    ('20261201_set_guest_push','set_guest_push'),
    -- 1205. Missing = the admin Data jobs section answers a permission error. record_data_job_run / data_jobs_overview are DELIBERATELY ABSENT (not client-callable; the 1205 H token asserts that).
    ('20261205_data_jobs','admin_data_jobs'),
    -- 1210. Missing = the Data jobs switch answers a permission error. data_job_gate / data_job_paused / the watchdog are DELIBERATELY ABSENT (not client-callable; the 1210 / 1211 H tokens assert that).
    ('20261210_data_jobs_switches','admin_set_data_job_paused'),
    -- 1247. Missing = the admin "hours" / "closed today" buttons answer a permission error. eatery_open_at is DELIBERATELY ABSENT (no client EXECUTE; the 1247 H token asserts that).
    ('20261247_eatery_hours','admin_set_eatery_hours'),
    ('20261247_eatery_hours','admin_set_eatery_closed_on'),
    -- 20261270: EXECUTE for authenticated only (the H token asserts anon / PUBLIC / service_role have none); red until it runs.
    ('20261270_admin_users_audit_lock','admin_audit_recent'),
    ('20261270_admin_users_audit_lock','admin_find_users'),
    ('20261270_admin_users_audit_lock','admin_recent_signups'),
    ('20261270_admin_users_audit_lock','admin_user_card'),
    ('20261270_admin_users_audit_lock','admin_set_user_role'),
    ('20261270_admin_users_audit_lock','admin_set_user_blocked'),
    -- 20261271: EXECUTE for authenticated on the four admin functions (the H token asserts anon / PUBLIC / service_role have none) and on partner_switches (anon + service_role too); red until it runs.
    ('20261271_admin_partner_switch','partner_switches'),
    ('20261271_admin_partner_switch','admin_partner_directory'),
    ('20261271_admin_partner_switch','admin_partner_listings'),
    ('20261271_admin_partner_switch','admin_set_partner_off'),
    ('20261271_admin_partner_switch','admin_undo_partner_off'),
    -- 20261272: EXECUTE for authenticated only on both admin functions (the H token asserts anon / PUBLIC / service_role have none); red until it runs.
    ('20261272_admin_search_moderation','admin_global_search'),
    ('20261272_admin_search_moderation','admin_moderate_report')
  ) e(m,o)

  UNION ALL
  -- ── H. BEHAVIOR / VERSION TOKENS — catches a CREATE OR REPLACE that never
  --       ran, leaving an older body/constraint (existence alone can't see it) ─
  SELECT 'H-version', z.m, z.label, CASE WHEN z.ok THEN 'OK' ELSE 'STALE/MISSING' END
  FROM (
    SELECT '0705_search_content_add_jobs' m, 'search_content covers job_postings' label,
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='search_content'
          AND pg_get_functiondef(p.oid) ILIKE '%job_postings%') ok
    -- ── 1193 / 1194: order status from the restaurant. Same discipline as the blocks around it: only to_regclass / to_regprocedure /
    --    catalogs, COALESCE around every subquery, red until applied, never an error. The block sits OUTSIDE every other migration's
    --    slice on purpose (the 1134 / 1132 / 1125 / 1144 probes cut their own). One count, one owner: the create / verify COMMENT
    --    suffix halves of the 1144 / 1134 tokens moved here (they end `20261193.` now), and the 1132 retention row is rewritten
    --    in the cron section for the new command. The function signatures in the older tokens were rewritten to the 4-arg / 2-arg ones.
    -- 1193-BEGIN
    UNION ALL SELECT '20261193_eatery_order_status','eatery_partners.order_status_enabled: boolean NOT NULL DEFAULT false (H token for the DEFAULT); no column ACL; (the eatery_partners policy set is owned by the 20261271 token)',
      COALESCE((SELECT a.atttypid = 'boolean'::regtype AND a.attnotnull AND a.attacl IS NULL FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'order_status_enabled' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) = 'false' FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                     WHERE d.adrelid = to_regclass('public.eatery_partners') AND a.attname = 'order_status_enabled'), false)
      -- policy count RETIRED by 20261271 (partner_off_hide is the third policy; one count, one owner)
    UNION ALL SELECT '20261193_eatery_order_status','eatery_orders status columns: status text NOT NULL DEFAULT sent; the six statuses, six reasons, nine full-name languages (never tr / en); cancel pair; token + language both or neither; still 0 policies, still ONE FK',
      COALESCE((SELECT a.atttypid = 'text'::regtype AND a.attnotnull FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_orders') AND a.attname = 'status' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) LIKE '''sent''%' FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                     WHERE d.adrelid = to_regclass('public.eatery_orders') AND a.attname = 'status'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%sent%' AND pg_get_constraintdef(c.oid) LIKE '%received%' AND pg_get_constraintdef(c.oid) LIKE '%preparing%' AND pg_get_constraintdef(c.oid) LIKE '%on_the_way%'
                           AND pg_get_constraintdef(c.oid) LIKE '%ready%' AND pg_get_constraintdef(c.oid) LIKE '%cancelled%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_status_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%pickup%' AND pg_get_constraintdef(c.oid) LIKE '%delivery%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_fulfilment_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%closed%' AND pg_get_constraintdef(c.oid) LIKE '%busy%' AND pg_get_constraintdef(c.oid) LIKE '%item_out%' AND pg_get_constraintdef(c.oid) LIKE '%no_delivery_there%'
                           AND pg_get_constraintdef(c.oid) LIKE '%unreachable%' AND pg_get_constraintdef(c.oid) LIKE '%other%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_cancel_reason_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%cancel_reason IS NOT NULL%' AND pg_get_constraintdef(c.oid) LIKE '%cancelled%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_cancel_pair_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%English%' AND pg_get_constraintdef(c.oid) LIKE '%Turkish%' AND pg_get_constraintdef(c.oid) LIKE '%Arabic%' AND pg_get_constraintdef(c.oid) LIKE '%Russian%'
                           AND pg_get_constraintdef(c.oid) LIKE '%Greek%' AND pg_get_constraintdef(c.oid) LIKE '%French%' AND pg_get_constraintdef(c.oid) LIKE '%Spanish%' AND pg_get_constraintdef(c.oid) LIKE '%German%'
                           AND pg_get_constraintdef(c.oid) LIKE '%Persian%' AND pg_get_constraintdef(c.oid) NOT LIKE '%''tr''%' AND pg_get_constraintdef(c.oid) NOT LIKE '%''en''%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_notify_lang_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%Expo(nent)?PushToken%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_notify_token_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%notify_token IS NULL%' AND pg_get_constraintdef(c.oid) LIKE '%notify_lang IS NULL%' AND c.convalidated
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_notify_pair_check'), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_orders') = 0
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.contype = 'f') = 1
    UNION ALL SELECT '20261193_eatery_order_status','eatery_order_events: RLS on, 0 policies, no anon/authenticated privilege (table or column), service_role writes; one FK to eatery_orders ON DELETE CASCADE and none on device_id',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_order_events')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_order_events') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.eatery_order_events'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_order_events'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_any_column_privilege('anon', to_regclass('public.eatery_order_events'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND NOT has_any_column_privilege('authenticated', to_regclass('public.eatery_order_events'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND has_table_privilege('service_role', to_regclass('public.eatery_order_events'), 'SELECT,INSERT,UPDATE,DELETE'), false)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_order_events') AND c.contype = 'f' AND c.confrelid = to_regclass('public.eatery_orders') AND c.confdeltype = 'c') = 1
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_order_events') AND c.contype = 'f') = 1
    UNION ALL SELECT '20261193_eatery_order_status','create_eatery_order(uuid,jsonb,text,text): p_mode checked before any write / lock (invalid_mode), stored as fulfilment; names p_partner, p_items, p_client_id, p_mode with 2 defaults; the old 3-argument function is gone; one overload; the 1125-1144 shapes survive',
      COALESCE(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%MESSAGE = ''invalid_mode''%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%p_mode IS NOT NULL AND p_mode NOT IN (''pickup'',''delivery'')%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%client_id, created_as_guest, is_test, fulfilment)%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%p_client_id, v_guest, v_test, p_mode)%'
           AND position('MESSAGE = ''invalid_mode''' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')))
               < position('pg_advisory_xact_lock' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')))
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%MESSAGE = ''order_not_supported''%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%JOIN public.eatery_item_options io%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%v_test := public.is_previewer() OR public.is_order_tester(v_uid);%', false)
      AND COALESCE((SELECT p.proargnames = ARRAY['p_partner','p_items','p_client_id','p_mode']::text[] AND p.pronargdefaults = 2 FROM pg_proc p WHERE p.oid = to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')), false)
      AND to_regprocedure('public.create_eatery_order(uuid,jsonb,text)') IS NULL
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_eatery_order') = 1
      AND COALESCE(obj_description(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), 'pg_proc') LIKE '%invalid_mode%'
           AND obj_description(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), 'pg_proc') LIKE '%20261193.', false)
    UNION ALL SELECT '20261193_eatery_order_status','verify_eatery_order(text,text): the status keys, can_manage through the helper, the 12-hour window, still no created_by / client_id / option id / notify key; names p_code, p_device; the old 1-argument function is gone; one overload',
      COALESCE(pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''order_status'',%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''status_open'',%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''status_enabled'',%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''can_manage'',%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''next'',%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%eatery_order_can_manage(v_o.partner_id, v_o.is_test, p_device)%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%interval ''12 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%view_count = view_count + 1%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) LIKE '%''detail'', l -> ''detail''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) NOT LIKE '%''created_by''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) NOT LIKE '%''client_id''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) NOT LIKE '%''notify_token''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) NOT LIKE '%''notify_lang''%'
           AND pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')) NOT LIKE '%option_id%', false)
      AND COALESCE((SELECT p.proargnames = ARRAY['p_code','p_device']::text[] AND p.pronargdefaults = 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.verify_eatery_order(text,text)')), false)
      AND to_regprocedure('public.verify_eatery_order(text)') IS NULL
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'verify_eatery_order') = 1
      -- RETIRED half: the comment ending '20261193.' (20261198 rewrote the comment for its view rule; the 1198 token owns it).
      AND COALESCE(obj_description(to_regprocedure('public.verify_eatery_order(text,text)'), 'pg_proc') LIKE '%can_manage%', false)
    UNION ALL SELECT '20261193_eatery_order_status','my_eatery_orders() / eatery_order_subscribe(): DEFINER, search_path pinned, authenticated EXECUTE only (not anon, not PUBLIC); own-orders filter; no view counting; no token returned',
      COALESCE((SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND r.rolname = 'authenticated')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon')))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.my_eatery_orders()'), to_regprocedure('public.eatery_order_subscribe(text,text,text)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.my_eatery_orders()'), to_regprocedure('public.eatery_order_subscribe(text,text,text)'))) = 2
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.my_eatery_orders()')) LIKE '%o.created_by = v_uid%'
           AND pg_get_functiondef(to_regprocedure('public.my_eatery_orders()')) LIKE '%interval ''24 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.my_eatery_orders()')) LIKE '%LIMIT 20%'
           AND pg_get_functiondef(to_regprocedure('public.my_eatery_orders()')) NOT LIKE '%view_count = view_count%'
           AND pg_get_functiondef(to_regprocedure('public.my_eatery_orders()')) NOT LIKE '%''notify_token''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_subscribe(text,text,text)')) LIKE '%created_by = v_uid FOR UPDATE%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_subscribe(text,text,text)')) LIKE '%MESSAGE = ''invalid_lang''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_subscribe(text,text,text)')) NOT LIKE '%view_count%', false)
    UNION ALL SELECT '20261193_eatery_order_status','eatery_order_next_statuses(text,text) IMMUTABLE and eatery_order_can_manage(uuid,boolean,text): owner postgres, search_path empty, NO EXECUTE for anon / authenticated / PUBLIC',
      COALESCE((SELECT bool_and(p.proconfig @> ARRAY['search_path=""'] AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated'))))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.eatery_order_next_statuses(text,text)'), to_regprocedure('public.eatery_order_can_manage(uuid,boolean,text)'))), false)
      AND COALESCE((SELECT p.provolatile = 'i' FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_order_next_statuses(text,text)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.eatery_order_next_statuses(text,text)'), to_regprocedure('public.eatery_order_can_manage(uuid,boolean,text)'))) = 2
    -- 1193-END
    -- 1194-BEGIN
    UNION ALL SELECT '20261194_eatery_order_status_partner','private.eatery_worker_key_hashes / _partner_pins / _partner_devices / _pin_attempts: RLS on, 0 policies, no anon/authenticated privilege (table, column), no PUBLIC; hash CHECKs; one PIN row per partner, at most one test PIN',
      (SELECT count(*) FROM pg_class c WHERE c.oid IN (to_regclass('private.eatery_worker_key_hashes'), to_regclass('private.eatery_partner_pins'), to_regclass('private.eatery_partner_devices'), to_regclass('private.eatery_pin_attempts'))) = 4
      AND COALESCE((SELECT bool_and(c.relrowsecurity
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0))
                  FROM pg_class c WHERE c.oid IN (to_regclass('private.eatery_worker_key_hashes'), to_regclass('private.eatery_partner_pins'), to_regclass('private.eatery_partner_devices'), to_regclass('private.eatery_pin_attempts'))), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename IN ('eatery_worker_key_hashes','eatery_partner_pins','eatery_partner_devices','eatery_pin_attempts')) = 0
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conname IN ('eatery_worker_key_hashes_hash_check','eatery_partner_pins_hash_check','eatery_partner_devices_hash_check') AND pg_get_constraintdef(c.oid) LIKE '%{64}%') = 3
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('private.eatery_partner_pins') AND c.contype = 'u') = 1
      AND (SELECT count(*) FROM pg_indexes WHERE schemaname = 'private' AND indexname = 'eatery_partner_pins_one_test_idx' AND indexdef LIKE '%UNIQUE%' AND indexdef LIKE '%scope = ''test''%') = 1
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('private.eatery_partner_devices') AND c.contype = 'u') = 1
    UNION ALL SELECT '20261194_eatery_order_status_partner','1194 internal functions (worker_key_ok, pin_generate, device_id, can_manage, pin_issue, push_text): owner postgres, NO EXECUTE for anon / authenticated / PUBLIC; one overload each',
      COALESCE((SELECT bool_and(pg_get_userbyid(p.proowner) = 'postgres'
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated'))))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.eatery_worker_key_ok()'), to_regprocedure('public.eatery_pin_generate()'), to_regprocedure('public.eatery_order_device_id(uuid,boolean,text)'),
                       to_regprocedure('public.eatery_order_can_manage(uuid,boolean,text)'), to_regprocedure('public.eatery_pin_issue(uuid,text)'), to_regprocedure('public.eatery_order_push_text(text,text,text)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('eatery_worker_key_ok','eatery_pin_generate','eatery_order_device_id','eatery_order_can_manage','eatery_pin_issue','eatery_order_push_text')) = 6
    UNION ALL SELECT '20261194_eatery_order_status_partner','admin_set_eatery_partner_pin: DEFINER, authenticated EXECUTE only (not anon / PUBLIC), body refuses a guest / non-admin; eatery_partner_enrol + eatery_order_set_status: DEFINER, anon + authenticated EXECUTE, never RAISE',
      COALESCE((SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND r.rolname = 'authenticated')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee = 0)
                       AND (EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND r.rolname = 'anon') = (p.proname <> 'admin_set_eatery_partner_pin')))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_set_eatery_partner_pin(uuid,text)'), to_regprocedure('public.eatery_partner_enrol(text,text)'), to_regprocedure('public.eatery_order_set_status(text,text,text,text)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_set_eatery_partner_pin(uuid,text)'), to_regprocedure('public.eatery_partner_enrol(text,text)'), to_regprocedure('public.eatery_order_set_status(text,text,text,text)'))) = 3
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_set_eatery_partner_pin(uuid,text)')) LIKE '%public.is_admin()%'
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_partner_pin(uuid,text)')) LIKE '%public.is_anonymous_session()%'
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_partner_pin(uuid,text)')) LIKE '%MESSAGE = ''forbidden''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) NOT LIKE '%RAISE EXCEPTION%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) NOT LIKE '%RAISE EXCEPTION%', false)
    UNION ALL SELECT '20261194_eatery_order_status_partner','Worker proof + device gate: worker_key_ok reads x-ada-worker-key and not is_previewer; device_id needs the key, an un-revoked device, its own partner or (test scope AND a test order); can_manage = device_id IS NOT NULL',
      COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_worker_key_ok()')) LIKE '%x-ada-worker-key%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_worker_key_ok()')) LIKE '%private.eatery_worker_key_hashes%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_worker_key_ok()')) NOT LIKE '%is_previewer%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_device_id(uuid,boolean,text)')) LIKE '%eatery_worker_key_ok()%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_device_id(uuid,boolean,text)')) LIKE '%d.revoked_at IS NULL%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_device_id(uuid,boolean,text)')) LIKE '%d.partner_id = p_partner%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_device_id(uuid,boolean,text)')) LIKE '%d.scope = ''test'' AND p_is_test IS TRUE%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_can_manage(uuid,boolean,text)')) LIKE '%eatery_order_device_id(p_partner, p_is_test, p_device) IS NOT NULL%', false)
    UNION ALL SELECT '20261194_eatery_order_status_partner','enrol: Worker key first, caps 5 / 10 / 30 on FAILED attempts checked before the PIN is compared, a salted hash compare, device limit 5; PIN issue: CSPRNG rejection sampling, salted hash, devices revoked, attempts cleared, PIN never raised',
      COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) LIKE '%eatery_worker_key_ok()%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) LIKE '%NOT a.ok AND a.at > now() - interval ''1 hour'') >= 5%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) LIKE '%interval ''15 minutes'') >= 10%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) LIKE '%interval ''24 hours'') >= 30%'
           AND position('''locked''' IN pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)'))) < position('encode(sha256' IN pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')))
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_enrol(text,text)')) LIKE '%revoked_at IS NULL%) >= 5%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_generate()')) LIKE '%16000000%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_generate()')) LIKE '%1000000%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_generate()')) LIKE '%gen_random_uuid%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_issue(uuid,text)')) LIKE '%revoked_at = now()%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_issue(uuid,text)')) LIKE '%DELETE FROM private.eatery_pin_attempts%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_issue(uuid,text)')) NOT LIKE '%RAISE NOTICE%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_pin_issue(uuid,text)')) NOT LIKE '%RAISE LOG%', false)
    UNION ALL SELECT '20261194_eatery_order_status_partner','set_status: Worker key, FOR UPDATE, forbidden before not-found details, 12-hour freeze (never expires_at), no-op on the same status, push in swallowed sub-blocks, token cleared on a final status, never counts a view',
      COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%eatery_worker_key_ok()%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%FOR UPDATE%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%now() >= v_o.created_at + interval ''12 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) NOT LIKE '%expires_at%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) NOT LIKE '%view_count%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%p_status IS NOT DISTINCT FROM v_o.status%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%net.http_post%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%EXCEPTION WHEN OTHERS%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%''order_status''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%notify_token = NULL, notify_lang = NULL%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%NOT v_o.created_as_guest%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_set_status(text,text,text,text)')) LIKE '%''order_status''%', false)
    UNION ALL SELECT '20261194_eatery_order_status_partner','eatery_order_push_text(text,text,text): IMMUTABLE, the approved Turkish and English words, the nine full English language names, no ISO code; push_log has no CHECK on kind',
      COALESCE((SELECT p.provolatile = 'i' FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_order_push_text(text,text,text)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) LIKE '%Siparişin hazır, gelip alabilirsin.%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) LIKE '%Your order is ready for pick-up.%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) LIKE '%Siparişin iptal edildi: {reason}%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) LIKE '%Restoran bu adrese teslimat yapmıyor.%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) LIKE '%''English'',''Turkish'',''Arabic'',''Russian'',''Greek'',''French'',''Spanish'',''German'',''Persian''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_order_push_text(text,text,text)')) NOT LIKE '%''tr''%', false)
      AND to_regclass('public.push_log') IS NOT NULL
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.push_log') AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%kind%') = 0
    -- 1194-END
    -- 20261195 Worker key hash (data). Red until applied, never an error: query_to_xml behind to_regclass. Exactly one row, and it
    --     is the hash of the Worker secret set on 2026-11-13 (a rotation migration retires this token).
    UNION ALL SELECT '20261195_eatery_worker_key','private.eatery_worker_key_hashes holds exactly one hash, the getadaapp Worker key of 2026-11-13, once 20261195 is applied',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261195_eatery_worker_key.sql')
      AND COALESCE(CASE WHEN to_regclass('private.eatery_worker_key_hashes') IS NULL THEN false ELSE
        (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM private.eatery_worker_key_hashes', false, true, '')))[1]::text = '1'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM private.eatery_worker_key_hashes WHERE key_sha256 = ''e2521b10b0c909008d587b61f84f134b2626c05702f3b57d2029ad5b128195b4''', false, true, '')))[1]::text = '1'
      END, false)
    -- 1197-BEGIN
    -- 20261197 admin_reset_eatery_pin_attempts: red until applied, never an error (to_regprocedure / aclexplode / COALESCE). The
    --     negatives are anchored to code shape (schema-qualified table names, a call paren) and paired with the positives.
    UNION ALL SELECT '20261197_eatery_pin_attempts_reset','admin_reset_eatery_pin_attempts(uuid,text): one overload, DEFINER, VOLATILE, owner postgres, search_path public, pg_temp; authenticated EXECUTE, no anon / PUBLIC; admin + non-guest gate; under the enrol lock, 3 resets per bucket per 24 hours (reset_limit before any write), then deletes ONE bucket of private.eatery_pin_attempts and logs it; 90-day log prune; never touches the PIN or device tables',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                       AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND r.rolname = 'authenticated')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_reset_eatery_pin_attempts') = 1
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%public.is_admin()%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%public.is_anonymous_session()%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%MESSAGE = ''forbidden''%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%pg_advisory_xact_lock(hashtext(''eatery_enrol:'' || p_scope%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%DELETE FROM private.eatery_pin_attempts WHERE scope = p_scope AND partner_id IS NOT DISTINCT FROM p_partner%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) NOT LIKE '%private.eatery_partner_pins%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) NOT LIKE '%private.eatery_partner_devices%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) NOT LIKE '%eatery_pin_issue(%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%r.scope = p_scope AND r.partner_id IS NOT DISTINCT FROM p_partner AND r.at > now() - interval ''24 hours'') >= 3%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%MESSAGE = ''reset_limit''%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%INSERT INTO private.eatery_pin_resets (scope, partner_id, admin_id) VALUES (p_scope, p_partner, auth.uid())%'
           AND pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)')) LIKE '%DELETE FROM private.eatery_pin_resets WHERE at < now() - interval ''90 days''%'
           AND position('''reset_limit''' IN pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)'))) < position('DELETE FROM private.eatery_pin_attempts' IN pg_get_functiondef(to_regprocedure('public.admin_reset_eatery_pin_attempts(uuid,text)'))), false)
    UNION ALL SELECT '20261197_eatery_pin_attempts_reset','private.eatery_pin_resets (admin reset log, holds admin user ids): RLS on, 0 policies, no anon / authenticated privilege (table, column, sequence), no PUBLIC; admin_id NOT NULL; bucket index (scope, partner_id, at)',
      to_regclass('private.eatery_pin_resets') IS NOT NULL
      AND COALESCE((SELECT c.relrowsecurity
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)
                  FROM pg_class c WHERE c.oid = to_regclass('private.eatery_pin_resets')), false)
      AND COALESCE((SELECT bool_and(NOT has_sequence_privilege('anon', s.oid, 'USAGE,SELECT,UPDATE') AND NOT has_sequence_privilege('authenticated', s.oid, 'USAGE,SELECT,UPDATE'))
                  FROM pg_class s JOIN pg_depend dp ON dp.objid = s.oid AND dp.classid = 'pg_class'::regclass AND dp.refclassid = 'pg_class'::regclass
                 WHERE s.relkind = 'S' AND dp.refobjid = to_regclass('private.eatery_pin_resets')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'eatery_pin_resets') = 0
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('private.eatery_pin_resets') AND a.attname = 'admin_id' AND a.attnotnull)
      AND (SELECT count(*) FROM pg_indexes WHERE schemaname = 'private' AND indexname = 'eatery_pin_resets_bucket_idx' AND indexdef LIKE '%(scope, partner_id, at)%') = 1
    -- 1197-END
    -- 1198-BEGIN
    -- 20261198 (order status slice 3): red until applied, never an error (to_regprocedure / aclexplode / COALESCE).
    UNION ALL SELECT '20261198_eatery_order_status_slice3','eatery_partner_device_revoke(text): one overload, DEFINER, VOLATILE, owner postgres, search_path public, pg_temp; EXECUTE exactly anon + authenticated (no PUBLIC); Worker-key gate first, 96-hex token check, revokes one live device by token sha256; no DELETE, never raises',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_partner_device_revoke(text)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.eatery_partner_device_revoke(text)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') = 'anon,authenticated', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'eatery_partner_device_revoke') = 1
      AND COALESCE(position('IF NOT public.eatery_worker_key_ok() THEN' IN pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)'))) > 0
           AND position('IF NOT public.eatery_worker_key_ok() THEN' IN pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)'))) < position('UPDATE private.eatery_partner_devices' IN pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)')))
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)')) LIKE '%p_device !~ ''^[0-9a-f]{96}$''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)')) LIKE '%WHERE d.token_sha256 = encode(sha256(convert_to(p_device, ''UTF8'')), ''hex'')%AND d.revoked_at IS NULL;%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)')) NOT LIKE '%DELETE FROM%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_partner_device_revoke(text)')) NOT LIKE '%RAISE EXCEPTION%', false)
    UNION ALL SELECT '20261198_eatery_order_status_slice3','verify_eatery_order(text,text): can_manage computed before the view UPDATE, which runs only IF NOT COALESCE(v_can, false) (a managing restaurant phone is not a view); comment states the rule',
      COALESCE(position('IF NOT COALESCE(v_can, false) THEN' IN pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)'))) > 0
           AND position('eatery_order_can_manage(v_o.partner_id, v_o.is_test, p_device)' IN pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)'))) < position('IF NOT COALESCE(v_can, false) THEN' IN pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')))
           AND position('IF NOT COALESCE(v_can, false) THEN' IN pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)'))) < position('view_count = view_count + 1' IN pg_get_functiondef(to_regprocedure('public.verify_eatery_order(text,text)')))
           AND obj_description(to_regprocedure('public.verify_eatery_order(text,text)'), 'pg_proc') LIKE '%UNLESS can_manage is true%'
           AND obj_description(to_regprocedure('public.verify_eatery_order(text,text)'), 'pg_proc') LIKE '%view rule 20261198.', false)
    UNION ALL SELECT '20261198_eatery_order_status_slice3','create_eatery_order(uuid,jsonb,text,text): the 18+ gate''s today is (now() AT TIME ZONE ''Europe/Nicosia'')::date; no Europe/Istanbul left',
      COALESCE(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%eatery_order_age_gate(v_dob, (now() AT TIME ZONE ''Europe/Nicosia'')::date)%'
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) NOT LIKE '%Europe/Istanbul%', false)
    -- 1198-END
    -- 1201-BEGIN
    -- 20261201 set_guest_push: red until applied, never an error (to_regprocedure / aclexplode / COALESCE). Negatives are
    --     anchored to code shape and paired with positives.
    UNION ALL SELECT '20261201_set_guest_push','set_guest_push(text,text): one overload, DEFINER, owner postgres, search_path empty; EXECUTE exactly authenticated (no PUBLIC / anon / service_role); guest-only gate (IS NOT TRUE) first; Expo token regex (10-64 inner chars); the nine full language names; updates only the caller''s row; exactly-one-row check',
      COALESCE((SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.proacl IS NOT NULL AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_guest_push(text,text)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.set_guest_push(text,text)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner) = 'authenticated', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'set_guest_push') = 1
      AND COALESCE(position('IF public.is_anonymous_session() IS NOT TRUE THEN' IN pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)'))) > 0
           AND position('IF public.is_anonymous_session() IS NOT TRUE THEN' IN pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)'))) < position('UPDATE public.profiles' IN pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)')))
           AND position('p_token !~ ''^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$''' IN pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)'))) > 0
           AND pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)')) LIKE '%ARRAY[''English'',''Turkish'',''Arabic'',''Russian'',''Greek'',''French'',''Spanish'',''German'',''Persian'']%'
           AND pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)')) LIKE '%UPDATE public.profiles SET push_token = p_token, preferred_language = p_lang WHERE id = auth.uid();%'
           AND pg_get_functiondef(to_regprocedure('public.set_guest_push(text,text)')) LIKE '%IF v_rows IS DISTINCT FROM 1 THEN%', false)
    -- Berke: guest tokens must not outlive the guest. The token sits on profiles, which goes with the auth user.
    UNION ALL SELECT '20261201_set_guest_push','profiles(id) -> auth.users(id): exactly one foreign key, ON DELETE CASCADE',
      COALESCE((SELECT count(*) = 1 AND bool_and(c.confdeltype = 'c')
                  FROM pg_constraint c
                 WHERE c.contype = 'f' AND c.conrelid = to_regclass('public.profiles') AND c.confrelid = to_regclass('auth.users')
                   AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = to_regclass('public.profiles') AND a.attname = 'id')]::smallint[]
                   AND c.confkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = to_regclass('auth.users') AND a.attname = 'id')]::smallint[]), false)
    -- 1201-END
    -- 1227-BEGIN
    -- 20261227 ad_house_daily + bump_house_ad_counter: red until applied, never an error (to_regclass / to_regprocedure / aclexplode / COALESCE).
    -- Table: RLS on; exactly ONE policy (admin-only SELECT); SELECT held by authenticated only; no write / TRUNCATE / REFERENCES / TRIGGER for anon or authenticated
    -- (table or column level); nothing for PUBLIC; the five anonymous columns and no sixth (the set IS the fact). Admin-only read, so a guest reads zero rows.
    UNION ALL SELECT '20261227_ad_house_daily','ad_house_daily: RLS on; exactly ad_house_daily_select_admin (SELECT, PERMISSIVE, authenticated, is_admin()); authenticated SELECT only, anon nothing, no write grant, no PUBLIC; exactly the five anonymous columns',
      COALESCE((SELECT c.relrowsecurity
                       AND has_table_privilege('authenticated', c.oid, 'SELECT')
                       AND NOT has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)
                  FROM pg_class c WHERE c.oid = to_regclass('public.ad_house_daily')), false)
      AND COALESCE((SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY policyname)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ad_house_daily')
                   = 'ad_house_daily_select_admin:SELECT:PERMISSIVE:{authenticated}', false)
      AND COALESCE((SELECT strpos(qual, 'is_admin') > 0 AND with_check IS NULL
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ad_house_daily' AND policyname = 'ad_house_daily_select_admin'), false)
      AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.ad_house_daily') AND a.attnum > 0 AND NOT a.attisdropped)
                   = 'day,module,position,tap_count,view_count', false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%''list_top''%' AND pg_get_constraintdef(c.oid) LIKE '%''list_inline''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''list_bottom''%' AND pg_get_constraintdef(c.oid) LIKE '%''detail_bottom''%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ad_house_daily') AND c.conname = 'ad_house_daily_position_check'), false)
    -- Function: one overload; SECURITY DEFINER with a pinned search_path; EXECUTE for anon and authenticated, none for PUBLIC (a default ACL is not a revoke).
    -- Body: the allow-list is EXACTLY the two house pairs. Positives are the two pair shapes; the negative is the count of `p_module = '` comparisons (2 = home, events),
    -- so a third module cannot be added by a stray CREATE OR REPLACE; the day is the Asia/Famagusta day; auth.uid() is never read (nothing may attach to a person).
    UNION ALL SELECT '20261227_ad_house_daily','bump_house_ad_counter(text,text,text): one overload, DEFINER, search_path pinned; EXECUTE anon + authenticated, no PUBLIC; body allows exactly (list_bottom, home) and (list_top, events); Famagusta day; no auth.uid()',
      COALESCE((SELECT p.prosecdef AND p.prorettype = 'void'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.bump_house_ad_counter(text,text,text)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'bump_house_ad_counter') = 1
      AND COALESCE((SELECT strpos(d, '(p_position = ''list_bottom'' AND p_module = ''home'')') > 0
                       AND strpos(d, '(p_position = ''list_top'' AND p_module = ''events'')') > 0
                       AND (length(d) - length(replace(d, 'p_module = ''', ''))) / length('p_module = ''') = 2
                       AND strpos(d, 'Asia/Famagusta') > 0
                       AND strpos(d, 'auth.uid()') = 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.bump_house_ad_counter(text,text,text)')) d) f), false)
    -- 1227-END
    -- 1228-BEGIN
    -- 20261228 KTFF tables + ktff_sync_due: red until applied, never an error (to_regclass / catalogs / COALESCE).
    -- Public data, so anon and authenticated read the three display tables and nobody but service_role touches ktff_sync_state.
    UNION ALL SELECT '20261228_live_scores_ktff','ktff_*: RLS on all five; exactly three policies (ktff_{leagues,standings,fixtures}_select_public: one permissive SELECT, anon + authenticated, USING true) and none on ktff_sync_state or ktff_logo_failures; anon/authenticated SELECT the three and nothing else; no write-class grant on any; ktff_sync_state and ktff_logo_failures unreadable to clients (table and column level); service_role writes all five; no PUBLIC',
      COALESCE((SELECT count(*) = 5 AND bool_and(c.relrowsecurity)
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.ktff_leagues'), to_regclass('public.ktff_standings'), to_regclass('public.ktff_fixtures'), to_regclass('public.ktff_sync_state'), to_regclass('public.ktff_logo_failures'))), false)
      -- total on ktff_% RETIRED by 20261275 (the follow tables add nine own-row policies; the 20261275 token owns them): these three tables still carry exactly their one public SELECT policy
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_leagues','ktff_standings','ktff_fixtures')) = 3
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_sync_state') = 0
      AND (SELECT count(*) FROM pg_policies p
            WHERE p.schemaname = 'public' AND p.tablename IN ('ktff_leagues','ktff_standings','ktff_fixtures')
              AND p.policyname = p.tablename || '_select_public' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
              AND p.roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(p.roles) = 2 AND p.qual = 'true') = 3
      AND COALESCE((SELECT bool_and(has_table_privilege('anon', t.o, 'SELECT') AND has_table_privilege('authenticated', t.o, 'SELECT'))
                      FROM (VALUES (to_regclass('public.ktff_leagues')), (to_regclass('public.ktff_standings')), (to_regclass('public.ktff_fixtures'))) t(o)), false)
      AND COALESCE((SELECT bool_and(NOT has_table_privilege(r.n, t.o, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                    AND NOT has_any_column_privilege(r.n, t.o, 'INSERT,UPDATE'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n),
                           (VALUES (to_regclass('public.ktff_leagues')), (to_regclass('public.ktff_standings')), (to_regclass('public.ktff_fixtures')), (to_regclass('public.ktff_sync_state')), (to_regclass('public.ktff_logo_failures'))) t(o)), false)
      AND COALESCE((SELECT bool_and(NOT has_table_privilege(r.n, to_regclass('public.ktff_sync_state'), 'SELECT')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.ktff_sync_state'), 'SELECT')
                                    AND NOT has_table_privilege(r.n, to_regclass('public.ktff_logo_failures'), 'SELECT')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.ktff_logo_failures'), 'SELECT'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n)), false)
      AND COALESCE((SELECT bool_and(has_table_privilege('service_role', t.o, 'SELECT,INSERT,UPDATE,DELETE'))
                      FROM (VALUES (to_regclass('public.ktff_leagues')), (to_regclass('public.ktff_standings')), (to_regclass('public.ktff_fixtures')), (to_regclass('public.ktff_sync_state')), (to_regclass('public.ktff_logo_failures'))) t(o)), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
                       WHERE c.relname LIKE 'ktff\_%' AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.grantee = 0)
    UNION ALL SELECT '20261228_live_scores_ktff','ktff_sync_due(): one overload, INVOKER, search_path pinned, STABLE; EXECUTE service_role only (no anon, authenticated, PUBLIC); body gates on the standings next_allowed_at, the 6-hour freshness and the -150 / +30 minute kickoff window',
      COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.ktff_sync_due()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ktff_sync_due') = 1
      AND COALESCE((SELECT strpos(d, 'next_allowed_at') > 0
                       AND strpos(d, 'interval ''6 hours''') > 0
                       AND strpos(d, 'interval ''150 minutes''') > 0
                       AND strpos(d, 'interval ''30 minutes''') > 0
                       AND strpos(d, 'FROM public.ktff_fixtures f') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_sync_due()')) d) f), false)
    -- 1228-END
    -- 1273-BEGIN
    -- 20261273 KTFF freshness in Data jobs: red until applied, never an error (to_regprocedure / COALESCE).
    UNION ALL SELECT '20261273_ktff_freshness','ktff_window_open(timestamptz): one overload, INVOKER, STABLE, boolean, search_path pinned; EXECUTE held by the owner only (no PUBLIC, anon, authenticated, service_role); body carries the -150 / +30 minute kickoff predicate of ktff_sync_due',
      COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner)
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.ktff_window_open(timestamptz)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ktff_window_open') = 1
      AND COALESCE((SELECT strpos(d, 'f.kickoff_at >= p_at - interval ''150 minutes''') > 0
                       AND strpos(d, 'f.kickoff_at <= p_at + interval ''30 minutes''') > 0
                       AND strpos(d, 'FROM public.ktff_fixtures f') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_window_open(timestamptz)')) d) f), false)
    UNION ALL SELECT '20261273_ktff_freshness','data_jobs_overview (1273 body): the live-scores-ktff arm sits after the second stale arm and before ELSE ok, calls ktff_window_open exactly twice (now and now - 45 min) and keeps the 45-minute last-ok test; the 20261210 token above still reads its own arms',
      COALESCE((SELECT strpos(d, 'WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN ''stale''') > 0
                       AND strpos(d, 'WHEN j.key = ''live-scores-ktff''') > 0
                       AND strpos(d, 'WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN ''stale''')
                           < strpos(d, 'WHEN j.key = ''live-scores-ktff''')
                       AND strpos(d, 'WHEN j.key = ''live-scores-ktff''') < strpos(d, 'ELSE ''ok'' END AS state')
                       AND (length(d) - length(replace(d, 'public.ktff_window_open(', ''))) / length('public.ktff_window_open(') = 2
                       AND strpos(d, 'public.ktff_window_open(p_now)') > 0
                       AND strpos(d, 'public.ktff_window_open(p_now - interval ''45 minutes'')') > 0
                       AND strpos(d, 'j.last_ok_at < p_now - interval ''45 minutes''') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) d) f), false)
    UNION ALL SELECT '20261273_ktff_freshness','data_jobs live-scores-ktff: runner cron_http, expected_every = 7 hours (NULL before 20261273)',
      COALESCE((SELECT count(*) = 1 AND bool_and(d.runner = 'cron_http' AND d.expected_every = interval '7 hours')
                  FROM public.data_jobs d WHERE d.key = 'live-scores-ktff'), false)
    -- 1273-END
    -- 1275-BEGIN
    -- 20261275 Canlı Skor follow: red until applied, never an error (to_regclass / to_regprocedure / catalogs / COALESCE). No notifications writer (push only): the 1066_notification_type writer count is NOT changed.
    -- Guests ARE allowed (Berke 2026-12-10): the three follow tables' nine policies are own-row, TO authenticated, and carry NO is_anonymous_session clause; sends + runs have zero policies and no app grant.
    UNION ALL SELECT '20261275_ktff_follow','ktff_{team_follows,match_follows,follow_settings,follow_sends,follow_runs}: RLS on all five; exactly nine own-row policies TO authenticated (settings: select/insert/update; follows: select/insert/delete), none naming is_anonymous_session, anon or public; sends + runs 0 policies and no anon / authenticated privilege (table or column); no PUBLIC; authenticated has no UPDATE on the follow tables and no DELETE on settings; service_role reads the follow tables and uses the ledger and runs',
      COALESCE((SELECT count(*) = 5 AND bool_and(c.relrowsecurity)
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'), to_regclass('public.ktff_follow_sends'), to_regclass('public.ktff_follow_runs'))), false)
      AND COALESCE((SELECT string_agg(tablename || '.' || policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY tablename COLLATE "C", policyname COLLATE "C")
                      FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings', 'ktff_follow_sends', 'ktff_follow_runs'))
                   = 'ktff_follow_settings.ktff_follow_settings_insert_own:INSERT:PERMISSIVE:{authenticated},ktff_follow_settings.ktff_follow_settings_select_own:SELECT:PERMISSIVE:{authenticated},ktff_follow_settings.ktff_follow_settings_update_own:UPDATE:PERMISSIVE:{authenticated},ktff_match_follows.ktff_match_follows_delete_own:DELETE:PERMISSIVE:{authenticated},ktff_match_follows.ktff_match_follows_insert_own:INSERT:PERMISSIVE:{authenticated},ktff_match_follows.ktff_match_follows_select_own:SELECT:PERMISSIVE:{authenticated},ktff_team_follows.ktff_team_follows_delete_own:DELETE:PERMISSIVE:{authenticated},ktff_team_follows.ktff_team_follows_insert_own:INSERT:PERMISSIVE:{authenticated},ktff_team_follows.ktff_team_follows_select_own:SELECT:PERMISSIVE:{authenticated}', false)
      AND COALESCE((SELECT bool_and(position('auth.uid()' IN coalesce(qual, with_check)) > 0 AND position('is_anonymous_session' IN coalesce(qual, with_check)) = 0)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')), false)
      AND COALESCE((SELECT bool_and(has_table_privilege('authenticated', c.oid, 'SELECT,INSERT')
                       AND NOT has_table_privilege('authenticated', c.oid, 'TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND has_table_privilege('service_role', c.oid, 'SELECT')
                       AND CASE WHEN c.relname = 'ktff_follow_settings' THEN has_table_privilege('authenticated', c.oid, 'UPDATE') AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
                                ELSE has_table_privilege('authenticated', c.oid, 'DELETE') AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE') AND NOT has_any_column_privilege('authenticated', c.oid, 'UPDATE') END)
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'))), false)
      AND COALESCE((SELECT bool_and(NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE'))
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.ktff_follow_sends'), to_regclass('public.ktff_follow_runs'))), false)
      AND COALESCE((SELECT bool_and(NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0))
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'), to_regclass('public.ktff_follow_sends'), to_regclass('public.ktff_follow_runs'))), false)
    UNION ALL SELECT '20261275_ktff_follow','ktff follow foreign keys: exactly four (team follows, match follows, settings, ledger), each to auth.users ON DELETE CASCADE (never SET NULL); ktff_match_follows has NO foreign key to ktff_fixtures; ktff_follow_runs has none; caps and shape CHECKs present',
      COALESCE((SELECT count(*) = 4 AND bool_and(c.confdeltype = 'c' AND c.confrelid = 'auth.users'::regclass)
                  FROM pg_constraint c WHERE c.contype = 'f' AND c.conrelid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'), to_regclass('public.ktff_follow_sends'), to_regclass('public.ktff_follow_runs'))), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%kind = ''reminder''%' AND pg_get_constraintdef(c.oid) LIKE '%kind = ''result''%' AND pg_get_constraintdef(c.oid) LIKE '%announced_kickoff_at IS NOT NULL%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_sends') AND c.conname = 'ktff_follow_sends_shape_check'), false)
    UNION ALL SELECT '20261275_ktff_follow','functions: ktff_team_follow_guard / ktff_match_follow_guard / set_ktff_scored_at / ktff_follow_due / ktff_follow_due_at / ktff_team_follow_matches / data_job_run_set_detail: one overload each, INVOKER, search_path pinned, no EXECUTE for anon, authenticated or PUBLIC; the two gates also EXECUTE for service_role; the three triggers are the BEFORE row triggers named for them; bodies carry the advisory lock, KF001-KF006, 10 / 30 caps, the empty -> present scored_at rule and the 22:30-08:00 quiet hours',
      COALESCE((SELECT count(*) = 7 AND bool_and(NOT p.prosecdef AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.ktff_team_follow_guard()'), to_regprocedure('public.ktff_match_follow_guard()'), to_regprocedure('public.set_ktff_scored_at()'),
                                                  to_regprocedure('public.ktff_follow_due()'), to_regprocedure('public.ktff_follow_due_at(timestamptz)'),
                                                  to_regprocedure('public.ktff_team_follow_matches(integer,integer,integer)'), to_regprocedure('public.data_job_run_set_detail(bigint,jsonb)'))), false)
      AND COALESCE((SELECT bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE'))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.ktff_follow_due()'), to_regprocedure('public.ktff_follow_due_at(timestamptz)'),
                                                  to_regprocedure('public.ktff_team_follow_matches(integer,integer,integer)'), to_regprocedure('public.data_job_run_set_detail(bigint,jsonb)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('ktff_team_follow_guard', 'ktff_match_follow_guard', 'set_ktff_scored_at', 'ktff_follow_due', 'ktff_follow_due_at', 'ktff_team_follow_matches', 'data_job_run_set_detail')) = 7
      AND (SELECT count(*) FROM pg_trigger tg WHERE NOT tg.tgisinternal AND (tg.tgtype & 3) = 3 AND (tg.tgtype & 4) = 4
              AND ((tg.tgrelid = to_regclass('public.ktff_team_follows') AND tg.tgname = 'ktff_team_follow_guard')
                OR (tg.tgrelid = to_regclass('public.ktff_match_follows') AND tg.tgname = 'ktff_match_follow_guard')
                OR (tg.tgrelid = to_regclass('public.ktff_fixtures') AND tg.tgname = 'set_ktff_scored_at' AND (tg.tgtype & 16) = 16))) = 3
      AND COALESCE((SELECT strpos(d, 'pg_advisory_xact_lock') > 0 AND strpos(d, '''KF001''') > 0 AND strpos(d, '''KF005''') > 0 AND strpos(d, '>= 10') > 0 AND strpos(d, '''42501''') > 0
                       AND strpos(d, 'RETURN NEW') < strpos(d, '''KF001''') AND strpos(d, 'NEW.created_at := now()') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_team_follow_guard()')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'pg_advisory_xact_lock') > 0 AND strpos(d, '''KF002''') > 0 AND strpos(d, '''KF003''') > 0 AND strpos(d, '''KF004''') > 0 AND strpos(d, '''KF006''') > 0 AND strpos(d, '>= 30') > 0
                       AND strpos(d, '00:00') > 0 AND strpos(d, 'RETURN NEW') < strpos(d, '''KF002''')
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_match_follow_guard()')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'TG_OP = ''INSERT''') > 0 AND strpos(d, 'clock_timestamp()') > 0 AND strpos(d, 'NEW.scored_at := OLD.scored_at') > 0
                       AND strpos(d, 'NEW.scored_at := NULL') > 0 AND strpos(d, 'NEW.scored_at := NULL') < strpos(d, 'NEW.scored_at := OLD.scored_at')
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.set_ktff_scored_at()')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'time ''08:00''') > 0 AND strpos(d, 'time ''22:30''') > 0 AND strpos(d, 'Asia/Famagusta') > 0 AND strpos(d, 'interval ''15 minutes''') > 0 AND strpos(d, 'interval ''75 minutes''') > 0
                       AND strpos(d, 'interval ''24 hours''') > 0 AND strpos(d, 'interval ''3 days''') > 0 AND strpos(d, 'FROM public.ktff_follow_sends s') > 0 AND strpos(d, 'f.scored_at') > 0 AND strpos(d, '!~') > 0
                       AND (length(d) - length(replace(d, 'ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)', ''))) / length('ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)') = 2
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_follow_due_at(timestamptz)')) d) f), false)
    UNION ALL SELECT '20261275_ktff_follow','team follows match by team AND league: ktff_team_follow_matches is same-league OR the id sits in exactly one standings league; data_job_runs.detail is NULL or a counts-only object (key unresolved_sides, non-negative integer); data_job_run_set_detail sets it once, service_role only',
      COALESCE((SELECT strpos(d, 'p_follow_league = p_fixture_league') > 0 AND strpos(d, 'count(DISTINCT s.league_id)') > 0 AND strpos(d, ') = 1') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_team_follow_matches(integer,integer,integer)')) d) f), false)
      AND COALESCE((SELECT format_type(a.atttypid, a.atttypmod) = 'jsonb' AND NOT a.attnotnull
                  FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_job_runs') AND a.attname = 'detail' AND a.attnum > 0 AND NOT a.attisdropped), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%unresolved_sides%' AND pg_get_constraintdef(c.oid) LIKE '%[0-9]{1,9}%' AND pg_get_constraintdef(c.oid) LIKE '%jsonb_typeof%'
                  FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_detail_check'), false)
      AND COALESCE((SELECT strpos(d, 'detail IS NULL') > 0 AND strpos(d, 'jsonb_typeof(p_detail)') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_job_run_set_detail(bigint,jsonb)')) d) f), false)
    UNION ALL SELECT '20261275_ktff_follow','ktff_fixtures: home_team_id / away_team_id integer and scored_at timestamptz (all nullable); the readable-by-everyone SELECT policy is unchanged (anon + authenticated see the new columns: public sport data)',
      COALESCE((SELECT count(*) = 3 AND bool_and(NOT a.attnotnull) AND bool_and(format_type(a.atttypid, a.atttypmod) = CASE a.attname WHEN 'scored_at' THEN 'timestamp with time zone' ELSE 'integer' END)
                  FROM pg_attribute a WHERE a.attrelid = to_regclass('public.ktff_fixtures') AND a.attname IN ('home_team_id', 'away_team_id', 'scored_at') AND a.attnum > 0 AND NOT a.attisdropped), false)
      AND COALESCE((SELECT bool_and(has_column_privilege('anon', to_regclass('public.ktff_fixtures'), c.col, 'SELECT') AND has_column_privilege('authenticated', to_regclass('public.ktff_fixtures'), c.col, 'SELECT')
                                    AND NOT has_column_privilege('anon', to_regclass('public.ktff_fixtures'), c.col, 'INSERT,UPDATE') AND NOT has_column_privilege('authenticated', to_regclass('public.ktff_fixtures'), c.col, 'INSERT,UPDATE'))
                  FROM (VALUES ('home_team_id'), ('away_team_id'), ('scored_at')) c(col)), false)
    UNION ALL SELECT '20261275_ktff_follow','data_jobs: ktff-follow-push (cron_http, push, switchable, not paused, expected_every NULL, sort 64, one cron job) and purge-ktff-follows (cron_sql, retention, not switchable, 36 h, sort 65); exactly one row covers each cron job',
      COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['ktff-follow-push']), false)
      AND COALESCE((SELECT runner = 'cron_http' AND kind = 'push' AND switchable AND NOT paused AND cron_jobnames = ARRAY['ktff-follow-push'] AND schedule_note IS NULL AND expected_every IS NULL AND sort = 64
                      FROM public.data_jobs WHERE key = 'ktff-follow-push'), false)
      AND COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['purge-ktff-follows']), false)
      AND COALESCE((SELECT runner = 'cron_sql' AND kind = 'retention' AND NOT switchable AND NOT paused AND cron_jobnames = ARRAY['purge-ktff-follows'] AND schedule_note IS NULL AND expected_every = interval '36 hours' AND sort = 65
                      FROM public.data_jobs WHERE key = 'purge-ktff-follows'), false)
    -- 1275-END
    -- 1283-BEGIN
    -- 20261283 Canlı Skor follow, people with no push token: red until applied, never an error (to_regclass / to_regprocedure / catalogs / COALESCE). No notifications writer: the 1066_notification_type writer count is NOT changed.
    -- ONE COUNT, ONE OWNER: the 20261275 tokens above count five ktff_follow tables and seven functions by name; the new table and helper are NOT in those lists, so none of them is bumped.
    UNION ALL SELECT '20261283_ktff_follow_no_token','ktff_follow_no_token: RLS on, zero policies, no privilege for anon / authenticated / PUBLIC (table or column), service_role has SELECT/INSERT/UPDATE/DELETE; exactly one foreign key, to auth.users ON DELETE CASCADE; kind CHECK reminder|result',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.ktff_follow_no_token')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_no_token') = 0
      AND COALESCE((SELECT NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee = 0)
                       AND has_table_privilege('service_role', c.oid, 'SELECT') AND has_table_privilege('service_role', c.oid, 'INSERT')
                       AND has_table_privilege('service_role', c.oid, 'UPDATE') AND has_table_privilege('service_role', c.oid, 'DELETE')
                  FROM pg_class c WHERE c.oid = to_regclass('public.ktff_follow_no_token')), false)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_no_token') AND c.contype = 'f') = 1
      AND COALESCE((SELECT bool_and(c.confrelid = 'auth.users'::regclass AND c.confdeltype = 'c') FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_no_token') AND c.contype = 'f'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%reminder%' AND pg_get_constraintdef(c.oid) LIKE '%result%' FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_no_token') AND c.conname = 'ktff_follow_no_token_kind_check'), false)
    UNION ALL SELECT '20261283_ktff_follow_no_token','ktff_follow_skipped_no_token(uuid,integer,text): one overload, INVOKER, STABLE, search_path pinned, no EXECUTE for anon, authenticated or PUBLIC, service_role can; ktff_follow_due_at carries it in exactly four places (a marker + still no token = not due); ktff_follow_runs.no_token integer NOT NULL DEFAULT 0, both run CHECKs know it (outcome no_token, no_token >= 0)',
      COALESCE((SELECT count(*) = 1 AND bool_and(NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND has_function_privilege('service_role', p.oid, 'EXECUTE'))
                  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ktff_follow_skipped_no_token'), false)
      AND COALESCE((SELECT (length(d) - length(replace(d, 'ktff_follow_skipped_no_token(', ''))) / length('ktff_follow_skipped_no_token(') = 4
                       AND strpos(d, 'ktff_follow_skipped_no_token(m.user_id, f.match_id, ''reminder'')') > 0 AND strpos(d, 'ktff_follow_skipped_no_token(t.user_id, f.match_id, ''reminder'')') > 0
                       AND strpos(d, 'ktff_follow_skipped_no_token(m.user_id, f.match_id, ''result'')') > 0 AND strpos(d, 'ktff_follow_skipped_no_token(t.user_id, f.match_id, ''result'')') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_follow_due_at(timestamptz)')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'push_token <> ''''') > 0 AND strpos(d, 'FROM public.ktff_follow_no_token k') > 0 AND strpos(d, 'FROM public.profiles p') > 0
                       AND strpos(d, 'FROM public.ktff_follow_settings z WHERE z.user_id = p_user AND z.push_token IS NOT NULL') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.ktff_follow_skipped_no_token(uuid,integer,text)')) d) f), false)
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_runs' AND column_name = 'no_token' AND data_type = 'integer' AND is_nullable = 'NO' AND column_default = '0')
      AND COALESCE((SELECT strpos(pg_get_constraintdef(c.oid), '''no_token''') > 0 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_outcome_check'), false)
      AND COALESCE((SELECT strpos(pg_get_constraintdef(c.oid), 'no_token >= 0') > 0 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_counts_check'), false)
    -- 20261283 (C), the match-only token: two nullable text columns on the person's own settings row, the same format CHECK as set_guest_push, the nine full English language names (no 'tr' / 'en'),
    -- exactly the three own-row policies TO authenticated (no policy touches another person's row), authenticated SELECT/INSERT/UPDATE only, anon nothing; the FK to auth.users still cascades. Red until applied.
    UNION ALL SELECT '20261283_ktff_follow_no_token','ktff_follow_settings.push_token / push_lang: nullable text, push_token CHECK = set_guest_push format, push_lang CHECK = the nine full English names (no tr / en); exactly 3 own-row policies TO authenticated; authenticated SELECT/INSERT/UPDATE only, anon none; FK to auth.users cascades',
      (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_settings' AND column_name IN ('push_token', 'push_lang') AND data_type = 'text' AND is_nullable = 'YES' AND column_default IS NULL) = 2
      AND COALESCE((SELECT strpos(pg_get_constraintdef(c.oid), 'Expo(nent)?PushToken') > 0 AND strpos(pg_get_constraintdef(c.oid), '{10,64}') > 0
                    FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.conname = 'ktff_follow_settings_push_token_check'), false)
      AND COALESCE((SELECT strpos(d, '''English''') > 0 AND strpos(d, '''Turkish''') > 0 AND strpos(d, '''Arabic''') > 0 AND strpos(d, '''Russian''') > 0 AND strpos(d, '''Greek''') > 0
                       AND strpos(d, '''French''') > 0 AND strpos(d, '''Spanish''') > 0 AND strpos(d, '''German''') > 0 AND strpos(d, '''Persian''') > 0
                       AND strpos(d, '''tr''') = 0 AND strpos(d, '''en''') = 0
                    FROM (SELECT pg_get_constraintdef(c.oid) d FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.conname = 'ktff_follow_settings_push_lang_check') x), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_settings') = 3
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_settings' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
             AND policyname IN ('ktff_follow_settings_select_own', 'ktff_follow_settings_insert_own', 'ktff_follow_settings_update_own')
             AND coalesce(qual, with_check) LIKE '%user_id = %auth.uid()%') = 3
      AND COALESCE((SELECT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE') AND NOT has_table_privilege('authenticated', c.oid, 'DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AND has_column_privilege('service_role', c.oid, 'push_token', 'SELECT') AND c.relrowsecurity
                    FROM pg_class c WHERE c.oid = to_regclass('public.ktff_follow_settings')), false)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.contype = 'f' AND c.confrelid = 'auth.users'::regclass AND c.confdeltype = 'c') = 1
    -- 20261283 (B), the Data jobs warning grade: data_job_runs accepts outcome 'warning' and a no_token count; record_data_job_run accepts 'warning'; the overview turns a warning run into state 'warning'
    -- and the attention line is STILL failed / stale / inactive-with-an-expectation (so the watchdog stays silent on amber). One overload each; no grant opened. Red until applied.
    UNION ALL SELECT '20261283_ktff_follow_no_token','Data jobs warning grade: data_job_runs_outcome_check has warning; data_job_runs_detail_check allows no_token; record_data_job_run (one overload) accepts warning; data_jobs_overview maps a warning run to state warning with attention unchanged (failed / stale / inactive-with-expectation only), owner-only EXECUTE',
      COALESCE((SELECT strpos(pg_get_constraintdef(c.oid), '''warning''') > 0 AND strpos(pg_get_constraintdef(c.oid), '''skipped_paused''') > 0
                FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_outcome_check'), false)
      AND COALESCE((SELECT strpos(pg_get_constraintdef(c.oid), 'no_token') > 0 AND strpos(pg_get_constraintdef(c.oid), 'unresolved_sides') > 0
                FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_detail_check'), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'record_data_job_run') = 1
      AND COALESCE((SELECT strpos(p.prosrc, '''skipped_paused'', ''warning''') > 0 FROM pg_proc p WHERE p.oid = to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'data_jobs_overview') = 1
      AND COALESCE((SELECT strpos(p.prosrc, 'WHEN j.l_outcome = ''warning'' THEN ''warning''') > 0 AND strpos(p.prosrc, 'WHEN ''warning'' THEN ''warning''') > 0
                       AND strpos(p.prosrc, '''attention'', (j.state IN (''failed'', ''stale'') OR (j.state = ''inactive'' AND j.expected_every IS NOT NULL))') > 0
                       AND strpos(p.prosrc, 'WHEN j.l_outcome = ''failed'' OR j.l_cut THEN ''failed''') < strpos(p.prosrc, 'AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN ''stale''')
                       AND strpos(p.prosrc, 'p_now - interval ''45 minutes'') THEN ''stale''') < strpos(p.prosrc, 'WHEN j.l_outcome = ''warning'' THEN ''warning''')
                       AND strpos(p.prosrc, 'WHEN j.l_outcome = ''warning'' THEN ''warning''') < strpos(p.prosrc, 'ELSE ''ok'' END AS state')
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner)
    -- 1283-END
    -- 1276-BEGIN
    -- 20261276 Data jobs: event-reminders and purge-event-going join the registry. Red until applied, never an error (to_regclass / to_regprocedure / catalogs / COALESCE).
    -- ONE COUNT, ONE OWNER: nothing here counts data_jobs rows (no earlier token does); the 20261273 overview token above still reads its own arms and is NOT bumped.
    -- The global "every cron job has exactly one row" rule is the derived row after the H block (section H-version, tag 20261276), next to the QUERY 2 20261205 row it repeats.
    UNION ALL SELECT '20261276_event_jobs_data_jobs','data_jobs: event-reminders (cron_http, push, not switchable, not paused, expected_every 1 hour, sort 36, one cron job) and purge-event-going (cron_sql, retention, not switchable, 36 h, sort 52); exactly one row covers each cron job',
      COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['event-reminders']), false)
      AND COALESCE((SELECT runner = 'cron_http' AND kind = 'push' AND NOT switchable AND NOT paused AND cron_jobnames = ARRAY['event-reminders'] AND schedule_note IS NULL AND expected_every = interval '1 hour' AND sort = 36
                      FROM public.data_jobs WHERE key = 'event-reminders'), false)
      AND COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['purge-event-going']), false)
      AND COALESCE((SELECT runner = 'cron_sql' AND kind = 'retention' AND NOT switchable AND NOT paused AND cron_jobnames = ARRAY['purge-event-going'] AND schedule_note IS NULL AND expected_every = interval '36 hours' AND sort = 52
                      FROM public.data_jobs WHERE key = 'purge-event-going'), false)
    UNION ALL SELECT '20261276_event_jobs_data_jobs','data_jobs_overview (1276 body): the event-reminders arm reads event_reminder_runs between the weekend-digest arm and the cron_sql arm (sent / nothing_due / off_sale_capped ok, running, six failure outcomes with error_class, else unknown_outcome); the 1205 / 1210 / 1273 arms are still there; INVOKER, search_path=public, owner-only EXECUTE',
      COALESCE((SELECT strpos(d, 'FROM public.weekend_digest_runs w') > 0 AND strpos(d, 'FROM public.event_reminder_runs er') > 0 AND strpos(d, '-- cron_sql jobs ONLY') > 0
                       AND strpos(d, 'FROM public.weekend_digest_runs w') < strpos(d, 'FROM public.event_reminder_runs er')
                       AND strpos(d, 'FROM public.event_reminder_runs er') < strpos(d, '-- cron_sql jobs ONLY')
                       AND strpos(d, 'SELECT ''event-reminders'', er.started_at, er.finished_at,') > 0
                       AND strpos(d, 'CASE er.outcome WHEN ''sent'' THEN ''ok'' WHEN ''nothing_due'' THEN ''ok'' WHEN ''off_sale_capped'' THEN ''ok''') > 0
                       AND strpos(d, 'WHEN ''running'' THEN ''running'' ELSE ''failed'' END,') > 0
                       AND strpos(d, 'WHEN er.outcome IN (''partial'', ''push_failed'', ''events_query_failed'', ''going_query_failed'', ''profiles_query_failed'', ''claim_failed'') THEN er.outcome') > 0
                       AND strpos(d, 'ELSE ''unknown_outcome'' END,') > 0
                       AND strpos(d, 'WHEN j.key = ''live-scores-ktff''') > 0
                       AND strpos(d, 'FROM public.data_job_runs r') > 0 AND strpos(d, 'SELECT ''duty-push'', p.started_at') > 0
                       AND strpos(d, 'JOIN cron.job_run_details d ON d.jobid = j.jobid') > 0
                       AND d NOT LIKE '%d.return_message%' AND d NOT LIKE '%j.command%' AND d NOT LIKE '%net._http_response%'
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) d) f), false)
      AND COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public']
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'data_jobs_overview') = 1
    -- 1276-END
    -- 1229-BEGIN
    -- 20261229 Döveç projects: red until applied, never an error (to_regclass / catalogs / COALESCE).
    UNION ALL SELECT '20261229_dovec_projects','dovec_settings: RLS on; exactly one policy dovec_settings_read (SELECT, PERMISSIVE, anon + authenticated, USING true); exactly one row (id = 1) with published DEFAULT false; anon/authenticated read id, published, suspended, whatsapp_e164, last_good_sync_at and no run column, no table-level SELECT (the EXACT readable set moved to the 20261235 token, which owns it since it adds two public URL columns) and write nothing; service_role UPDATEs only suspended, last_good_sync_at and the three run columns (never published or whatsapp_e164) and cannot INSERT or DELETE; no PUBLIC',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.dovec_settings')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_settings') = 1
      AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'dovec_settings'
              AND p.policyname = 'dovec_settings_read' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
              AND p.roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(p.roles) = 2 AND p.qual = 'true') = 1
      AND COALESCE((SELECT count(*) = 1 AND bool_and(s.id = 1) FROM public.dovec_settings s), false)
      AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) = 'false'
                      FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                     WHERE d.adrelid = to_regclass('public.dovec_settings') AND a.attname = 'published'), false)
      AND COALESCE((SELECT bool_and(has_column_privilege(r.n, to_regclass('public.dovec_settings'), c.col, 'SELECT'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n),
                           (VALUES ('id'), ('published'), ('suspended'), ('whatsapp_e164'), ('last_good_sync_at')) c(col)), false)
      AND COALESCE((SELECT bool_and(NOT has_column_privilege(r.n, to_regclass('public.dovec_settings'), c.col, 'SELECT'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n),
                           (VALUES ('last_run_at'), ('last_run_status'), ('last_run_detail')) c(col)), false)
      AND COALESCE((SELECT bool_and(NOT has_table_privilege(r.n, to_regclass('public.dovec_settings'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.dovec_settings'), 'INSERT,UPDATE'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n)), false)
      AND COALESCE(has_table_privilege('service_role', to_regclass('public.dovec_settings'), 'SELECT')
                   AND NOT has_table_privilege('service_role', to_regclass('public.dovec_settings'), 'INSERT,DELETE,TRUNCATE')
                   AND (SELECT bool_and(has_column_privilege('service_role', to_regclass('public.dovec_settings'), c.col, 'UPDATE'))
                          FROM (VALUES ('suspended'), ('last_good_sync_at'), ('last_run_at'), ('last_run_status'), ('last_run_detail')) c(col))
                   AND (SELECT bool_and(NOT has_column_privilege('service_role', to_regclass('public.dovec_settings'), c.col, 'UPDATE'))
                          FROM (VALUES ('id'), ('published'), ('whatsapp_e164')) c(col)), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.dovec_settings') AND a.grantee = 0)
    UNION ALL SELECT '20261229_dovec_projects','dovec_projects: RLS on; the policy dovec_projects_read (SELECT, PERMISSIVE, anon + authenticated); anon/authenticated SELECT and nothing else; service_role SELECT, INSERT, UPDATE and NO DELETE; no PUBLIC. What its USING says is owned by the 20261231 token (the 20261229 dovec_feed_is_fresh() expression was replaced)',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.dovec_projects')), false)
      -- total policy count RETIRED by 20261271 (partner_off_hide is the second policy on this table; the named policy below stays asserted)
      AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'dovec_projects'
              AND p.policyname = 'dovec_projects_read' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
              AND p.roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(p.roles) = 2
              ) = 1
      AND COALESCE((SELECT bool_and(has_table_privilege(r.n, to_regclass('public.dovec_projects'), 'SELECT')
                                    AND NOT has_table_privilege(r.n, to_regclass('public.dovec_projects'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.dovec_projects'), 'INSERT,UPDATE'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n)), false)
      AND COALESCE(has_table_privilege('service_role', to_regclass('public.dovec_projects'), 'SELECT,INSERT,UPDATE')
                   AND NOT has_table_privilege('service_role', to_regclass('public.dovec_projects'), 'DELETE,TRUNCATE'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.dovec_projects') AND a.grantee = 0)
    UNION ALL SELECT '20261229_dovec_projects','dovec_leads: RLS on with ZERO policies; anon and authenticated hold no privilege of any kind (table or column); service_role SELECT, INSERT, UPDATE and NO DELETE; no PUBLIC; the ONLY foreign key is to dovec_projects (none on user_id, so account deletion cannot be blocked or cascaded); the AFTER DELETE trigger dovec_leads_forget_user sits on profiles',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.dovec_leads')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_leads') = 0
      AND COALESCE((SELECT bool_and(NOT has_table_privilege(r.n, to_regclass('public.dovec_leads'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.dovec_leads'), 'SELECT,INSERT,UPDATE,REFERENCES'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n)), false)
      AND COALESCE(has_table_privilege('service_role', to_regclass('public.dovec_leads'), 'SELECT,INSERT,UPDATE')
                   AND NOT has_table_privilege('service_role', to_regclass('public.dovec_leads'), 'DELETE,TRUNCATE'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.dovec_leads') AND a.grantee = 0)
      AND COALESCE((SELECT count(*) = 1 AND bool_and(k.confrelid = to_regclass('public.dovec_projects'))
                      FROM pg_constraint k WHERE k.conrelid = to_regclass('public.dovec_leads') AND k.contype = 'f'), false)
      AND COALESCE((SELECT count(*) = 1 FROM pg_trigger tg
                     WHERE NOT tg.tgisinternal AND tg.tgname = 'dovec_leads_forget_user' AND tg.tgrelid = 'public.profiles'::regclass
                       AND (tg.tgtype & 1) = 1 AND (tg.tgtype & 2) = 0 AND (tg.tgtype & 8) = 8), false)
    UNION ALL SELECT '20261229_dovec_projects','dovec_feed_is_fresh(): one overload, DEFINER, STABLE, search_path pinned; EXECUTE anon + authenticated + service_role, no PUBLIC; false when the row is missing, suspended, or the last good sync is 24 hours old. dovec_lead_counts(): one overload, DEFINER, admin gate (is_admin()) in the body; EXECUTE authenticated only (no anon, no PUBLIC). dovec_leads_wipe_pii() and dovec_leads_forget_user(): DEFINER, no EXECUTE for anon, authenticated or PUBLIC; the wipe is service_role only',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_feed_is_fresh()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_feed_is_fresh') = 1
      AND COALESCE((SELECT strpos(d, 'interval ''24 hours''') > 0 AND strpos(d, 'suspended') > 0 AND strpos(d, 'last_good_sync_at') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.dovec_feed_is_fresh()')) d) f), false)
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL
                       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'is_admin()') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_lead_counts()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_lead_counts') = 1
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_leads_wipe_pii()')), false)
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_leads_forget_user()')), false)
    UNION ALL SELECT '20261229_dovec_projects','dovec_project_coords: RLS on with ZERO policies; anon and authenticated hold no privilege of any kind (table or column); service_role SELECT only (the DEFINER function writes); no PUBLIC; exactly the five agreed seeds with their exact coordinates; dovec_settings.whatsapp_e164 is the agreed sales line. dovec_sync_coords(): DEFINER, search_path pinned, service_role only, byte-exact name match (COLLATE "C"), never clears a coordinate. dovec_coord_status(): DEFINER, STABLE, no PUBLIC (since 20261231 it is the admin-or-service gate in front of dovec_coord_report(), anon holds no EXECUTE; the 20261231 token owns what it returns and to whom)',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.dovec_project_coords')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_project_coords') = 0
      AND COALESCE((SELECT bool_and(NOT has_table_privilege(r.n, to_regclass('public.dovec_project_coords'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                    AND NOT has_any_column_privilege(r.n, to_regclass('public.dovec_project_coords'), 'SELECT,INSERT,UPDATE,REFERENCES'))
                      FROM (VALUES ('anon'), ('authenticated')) r(n)), false)
      AND COALESCE(has_table_privilege('service_role', to_regclass('public.dovec_project_coords'), 'SELECT')
                   AND NOT has_table_privilege('service_role', to_regclass('public.dovec_project_coords'), 'INSERT,UPDATE,DELETE,TRUNCATE'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.dovec_project_coords') AND a.grantee = 0)
      AND COALESCE((SELECT count(*) = 5 AND count(*) FILTER (WHERE (c.seed_name, c.latitude, c.longitude) IN (
                        ('D-Point', 35.2695453, 33.9016350), ('Natulux', 35.3632832, 33.6722565), ('Courtyard Platinum', 35.3261494, 33.9589785),
                        ('Querencia Long Beach', 35.2656637, 33.9091918), ('Long Beach Panorama', 35.2572000, 33.8945000))) = 5
                      FROM public.dovec_project_coords c), false)
      AND COALESCE((SELECT s.whatsapp_e164 = '+905338880515' FROM public.dovec_settings s WHERE s.id = 1), false)
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'COLLATE "C"') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'IS DISTINCT FROM') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_sync_coords()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_sync_coords') = 1
      AND COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.proacl IS NOT NULL
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_coord_status()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_coord_status') = 1
    UNION ALL SELECT '20261229_dovec_projects','the single test enquiry: dovec_leads.is_test is NOT NULL DEFAULT false; the external_id CHECK allows only ADA-<n> for real rows and TEST-1 for is_test; project_id may be NULL only for is_test; at most one is_test row (partial unique index); dovec_lead_counts() and the rate-limit trigger function both exclude is_test',
      COALESCE((SELECT a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = 'false'
                  FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                 WHERE a.attrelid = to_regclass('public.dovec_leads') AND a.attname = 'is_test'), false)
      AND COALESCE((SELECT strpos(pg_get_constraintdef(k.oid), 'TEST-1') > 0 AND strpos(pg_get_constraintdef(k.oid), 'is_test') > 0
                  FROM pg_constraint k WHERE k.conrelid = to_regclass('public.dovec_leads') AND k.conname = 'dovec_leads_external_id_check'), false)
      AND COALESCE((SELECT strpos(pg_get_constraintdef(k.oid), 'project_id IS NOT NULL') > 0 AND strpos(pg_get_constraintdef(k.oid), 'is_test') > 0
                  FROM pg_constraint k WHERE k.conrelid = to_regclass('public.dovec_leads') AND k.conname = 'dovec_leads_project_check'), false)
      AND COALESCE((SELECT strpos(i.indexdef, 'UNIQUE') > 0 AND strpos(i.indexdef, 'WHERE is_test') > 0
                  FROM pg_indexes i WHERE i.schemaname = 'public' AND i.indexname = 'dovec_leads_one_test_idx'), false)
      AND COALESCE((SELECT strpos(pg_get_functiondef(p.oid), 'NOT l.is_test') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_lead_counts()')), false)
      AND COALESCE((SELECT strpos(pg_get_functiondef(p.oid), 'NEW.is_test') > 0 AND strpos(pg_get_functiondef(p.oid), 'AND NOT is_test') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_leads_enforce_limits()')), false)
    -- 1229-END
    -- 1240-BEGIN
    -- 20261240 Dovec enquiry limits: the trigger function runs as its owner and skips a repeated request. Owns the SECURITY shape of dovec_leads_enforce_limits (the 20261229 token above keeps only its is_test halves; one count, one owner). Red until applied, never an error (to_regprocedure / catalogs / COALESCE).
    UNION ALL SELECT '20261240_dovec_leads_limits_definer','dovec_leads_enforce_limits(): SECURITY DEFINER with search_path pinned (one search_path config entry, no public in it); body skips a repeat of (user_id, client_request_id) so the unique constraint answers 23505, not DV429; EXECUTE held by none of anon, authenticated, service_role, PUBLIC; exactly one BEFORE INSERT row trigger on dovec_leads uses it; dovec_leads has zero policies and its function owner can read every row (BYPASSRLS or superuser, or the table owner under plain, non-forced RLS)',
      COALESCE((SELECT p.prosecdef
                  AND (SELECT count(*) FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') = 1
                  AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%' AND c LIKE '%public%')
                  AND strpos(pg_get_functiondef(p.oid), 'NEW.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.dovec_leads WHERE user_id = NEW.user_id AND client_request_id = NEW.client_request_id)') > 0
                  AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                  AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_leads_enforce_limits()')), false)
      AND (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = to_regclass('public.dovec_leads') AND NOT tg.tgisinternal
              AND tg.tgfoid = to_regprocedure('public.dovec_leads_enforce_limits()') AND tg.tgtype & 7 = 7) = 1
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_leads') = 0
      AND COALESCE((SELECT r.rolbypassrls OR r.rolsuper OR (c.relowner = p.proowner AND NOT c.relforcerowsecurity)
                      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner, pg_class c
                     WHERE p.oid = to_regprocedure('public.dovec_leads_enforce_limits()') AND c.oid = to_regclass('public.dovec_leads')), false)
    -- 1240-END
    -- 1242-BEGIN
    -- 20261242 Dovec undelivered notice. Owns: the two columns' type/default, the notifications type value (and that older values survive), the owner-only EXECUTE and pinned search_path of both functions, the notifier's picker shape, and that dovec_leads stays service-role only. Red until applied, never an error (to_regprocedure / catalogs).
    UNION ALL SELECT '20261242_dovec_undelivered_notice','send_live boolean NOT NULL DEFAULT false; undelivered_notified_at nullable timestamptz; notifications_type_check admits dovec_undelivered and still admits message and admin_alert',
      COALESCE((SELECT a.attnotnull AND a.atttypid = 'boolean'::regtype AND pg_get_expr(d.adbin, d.adrelid) = 'false'
                  FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                 WHERE a.attrelid = to_regclass('public.dovec_leads') AND a.attname = 'send_live' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT NOT a.attnotnull AND a.atttypid = 'timestamptz'::regtype
                  FROM pg_attribute a WHERE a.attrelid = to_regclass('public.dovec_leads') AND a.attname = 'undelivered_notified_at' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT strpos(pg_get_constraintdef(k.oid), '''dovec_undelivered''::text') > 0 AND strpos(pg_get_constraintdef(k.oid), '''message''::text') > 0
                           AND strpos(pg_get_constraintdef(k.oid), '''admin_alert''::text') > 0
                  FROM pg_constraint k WHERE k.conrelid = to_regclass('public.notifications') AND k.conname = 'notifications_type_check'), false)
    UNION ALL SELECT '20261242_dovec_undelivered_notice','dovec_notify_undelivered() and dovec_undelivered_text(): owner postgres, search_path pinned to empty, EXECUTE for nobody but the owner; the notifier is SECURITY DEFINER and picks only NOT is_test + send_live + user + not wiped + not yet notified, with a row lock',
      COALESCE((SELECT bool_and(p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=""']
                  AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner)
                  AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.dovec_notify_undelivered()'), to_regprocedure('public.dovec_undelivered_text(text,text,text)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.dovec_notify_undelivered()'), to_regprocedure('public.dovec_undelivered_text(text,text,text)'))) = 2
      AND COALESCE((SELECT p.prosecdef AND strpos(pg_get_functiondef(p.oid), 'NOT l.is_test AND l.send_live AND l.user_id IS NOT NULL AND l.pii_wiped_at IS NULL AND l.undelivered_notified_at IS NULL') > 0
                           AND strpos(pg_get_functiondef(p.oid), 'FOR UPDATE OF l SKIP LOCKED') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_notify_undelivered()')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_leads') = 0
      AND NOT has_column_privilege('anon', to_regclass('public.dovec_leads'), 'send_live', 'SELECT')
      AND NOT has_column_privilege('authenticated', to_regclass('public.dovec_leads'), 'send_live', 'SELECT')
      AND NOT has_column_privilege('authenticated', to_regclass('public.dovec_leads'), 'undelivered_notified_at', 'SELECT')
      AND COALESCE(has_column_privilege('service_role', to_regclass('public.dovec_leads'), 'send_live', 'SELECT'), false)
    -- 1242-END
    -- 1243-BEGIN
    -- 20261244 supersedes the two tokens this block held: they named the (text, boolean) signature, which 20261244 drops, and asserted one overload. The function's posture and body anchors are owned by the 1244 block (one count, one owner).
    -- 1243-END
    -- 1244-BEGIN
    -- 20261244 Dovec forget one enquiry with an e-mail match (dovec_lead_forget(text, text, boolean)): owns the function's posture and body anchors, replacing the 1243 tokens. Red until applied, never an error (to_regprocedure / catalogs). No G row: nothing here is EXECUTE for authenticated.
    UNION ALL SELECT '20261244_dovec_lead_forget_email','dovec_lead_forget(text, text, boolean): the ONLY overload (the (text, boolean) form is gone), owner postgres, SECURITY DEFINER, search_path pinned to empty, jsonb, EXECUTE for exactly the owner and service_role (not PUBLIC, anon, authenticated)',
      COALESCE((SELECT p.proowner = 'postgres'::regrole AND p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND p.prorettype = 'jsonb'::regtype
                  AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                  AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                  AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                   WHERE a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner AND a.grantee IS DISTINCT FROM 'service_role'::regrole::oid)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_lead_forget(text,text,boolean)')), false)
      AND (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'dovec_lead_forget') = 1
      AND to_regprocedure('public.dovec_lead_forget(text,boolean)') IS NULL
    UNION ALL SELECT '20261244_dovec_lead_forget_email','dovec_lead_forget body: locks the row on apply, accepts only ^ADA-[0-9]+$, refuses is_test, settles only sent/rejected/failed/mock, requires the lower-cased trimmed e-mail to match, holds no RAISE (it handles an e-mail), and its UPDATE wipes the five fields without ever naming status',
      COALESCE((SELECT strpos(pg_get_functiondef(p.oid), 'FOR UPDATE') > 0
                   AND strpos(pg_get_functiondef(p.oid), 'p_reference ~ ''^ADA-[0-9]+$''') > 0
                   AND strpos(pg_get_functiondef(p.oid), 'NOT v_is_test') > 0
                   AND strpos(pg_get_functiondef(p.oid), '''sent'',''rejected'',''failed'',''mock''') > 0
                   AND strpos(pg_get_functiondef(p.oid), 'lower(btrim(p_email') > 0
                   AND strpos(pg_get_functiondef(p.oid), 'AND v_settled AND v_match') > 0
                   AND strpos(pg_get_functiondef(p.oid), 'RAISE') = 0
                   AND strpos(substr(pg_get_functiondef(p.oid), position('UPDATE public.dovec_leads' IN pg_get_functiondef(p.oid)),
                                     position('WHERE id = v_id' IN pg_get_functiondef(p.oid)) - position('UPDATE public.dovec_leads' IN pg_get_functiondef(p.oid))), 'user_id = NULL') > 0
                   AND substr(pg_get_functiondef(p.oid), position('UPDATE public.dovec_leads' IN pg_get_functiondef(p.oid)),
                              position('WHERE id = v_id' IN pg_get_functiondef(p.oid)) - position('UPDATE public.dovec_leads' IN pg_get_functiondef(p.oid))) !~ 'status'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_lead_forget(text,text,boolean)')), false)
    -- 1244-END
    -- 1235-BEGIN
    -- 20261235 Döveç privacy URLs: owns the exact readable column set of dovec_settings (one count, one owner; the 20261229 token no longer says "exactly"). Red until applied, never an error: the URL values are read through to_jsonb(s) because a bare s.privacy_url_tr would kill QUERY 1 (42703) before the column exists.
    UNION ALL SELECT '20261235_dovec_privacy_url','dovec_settings privacy URLs: anon and authenticated read EXACTLY id, last_good_sync_at, privacy_url_en, privacy_url_tr, published, suspended, whatsapp_e164 (no run column) and write no column; service_role UPDATEs exactly suspended, last_good_sync_at, last_run_at, last_run_status, last_run_detail (no privacy_url_*); both URL columns are NULL or https with no whitespace, at most 500 chars (named CHECKs dovec_settings_privacy_url_{tr,en}_check); the single row holds exactly https://www.dovecgroup.com/tr/privacy-policy and https://www.dovecgroup.com/en/privacy-policy; published is NOT asserted here (go-live flips it; the 20261229 token owns its DEFAULT false)',
      COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) = 'id,last_good_sync_at,privacy_url_en,privacy_url_tr,published,suspended,whatsapp_e164'
                  FROM pg_attribute a, (VALUES ('anon')) r(n)
                 WHERE a.attrelid = to_regclass('public.dovec_settings') AND a.attnum > 0 AND NOT a.attisdropped
                   AND has_column_privilege(r.n, a.attrelid, a.attnum, 'SELECT')), false)
      AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) = 'id,last_good_sync_at,privacy_url_en,privacy_url_tr,published,suspended,whatsapp_e164'
                  FROM pg_attribute a, (VALUES ('authenticated')) r(n)
                 WHERE a.attrelid = to_regclass('public.dovec_settings') AND a.attnum > 0 AND NOT a.attisdropped
                   AND has_column_privilege(r.n, a.attrelid, a.attnum, 'SELECT')), false)
      AND COALESCE((SELECT NOT bool_or(has_column_privilege(r.n, a.attrelid, a.attnum, 'INSERT,UPDATE,REFERENCES'))
                  FROM pg_attribute a, (VALUES ('anon'), ('authenticated')) r(n)
                 WHERE a.attrelid = to_regclass('public.dovec_settings') AND a.attnum > 0 AND NOT a.attisdropped), false)
      AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) = 'last_good_sync_at,last_run_at,last_run_detail,last_run_status,suspended'
                  FROM pg_attribute a
                 WHERE a.attrelid = to_regclass('public.dovec_settings') AND a.attnum > 0 AND NOT a.attisdropped
                   AND has_column_privilege('service_role', a.attrelid, a.attnum, 'UPDATE')), false)
      AND (SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.dovec_settings') AND contype = 'c'
              AND conname IN ('dovec_settings_privacy_url_tr_check', 'dovec_settings_privacy_url_en_check')
              AND pg_get_constraintdef(oid) LIKE '%https://%' AND pg_get_constraintdef(oid) LIKE '%500%') = 2
      AND COALESCE((SELECT count(*) = 1 AND bool_and(to_jsonb(s) ->> 'privacy_url_tr' = 'https://www.dovecgroup.com/tr/privacy-policy'
                                                  AND to_jsonb(s) ->> 'privacy_url_en' = 'https://www.dovecgroup.com/en/privacy-policy')
                      FROM public.dovec_settings s WHERE s.id = 1), false)
    -- 1235-END
    -- 1231-BEGIN
    -- 20261231 Dovec read gate: red until applied, never an error (to_regclass / catalogs / COALESCE).
    UNION ALL SELECT '20261231_dovec_read_gate','dovec_projects read gate: the policy dovec_projects_read, whose USING reads listed AND dovec_projects_visible() (not the 20261229 dovec_feed_is_fresh() expression); dovec_projects_visible(): one overload, DEFINER, STABLE, boolean, search_path pinned, EXECUTE anon + authenticated + service_role, no PUBLIC, body = is_admin() OR (published AND dovec_feed_is_fresh()); dovec_settings.published is false and its DEFAULT is false',
      -- total policy count RETIRED by 20261271 (partner_off_hide is the second policy on this table; the named policy below stays asserted)
      (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'dovec_projects'
              AND p.policyname = 'dovec_projects_read' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
              AND p.roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(p.roles) = 2
              AND strpos(p.qual, 'listed') > 0 AND strpos(p.qual, 'dovec_projects_visible') > 0 AND strpos(p.qual, 'dovec_feed_is_fresh') = 0) = 1
      AND COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'public.is_admin()') > 0
                       AND strpos(pg_get_functiondef(p.oid), 's.published') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'public.dovec_feed_is_fresh()') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_projects_visible()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_projects_visible') = 1
      AND COALESCE((SELECT s.published = false FROM public.dovec_settings s WHERE s.id = 1), false)
      AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) = 'false' FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                     WHERE d.adrelid = to_regclass('public.dovec_settings') AND a.attname = 'published'), false)
    UNION ALL SELECT '20261231_dovec_read_gate','dovec_coord_report(): DEFINER, STABLE, search_path pinned, NO EXECUTE for anon, authenticated, service_role or PUBLIC (only DEFINER code calls it), one overload. dovec_coord_status(): DEFINER, STABLE, body raises DOVEC_NOT_PUBLIC unless auth.role() is service_role or is_admin() (never the published path), then returns dovec_coord_report(); EXECUTE for authenticated and service_role only, NOT anon, no PUBLIC. dovec_sync_coords(): body returns dovec_coord_report() not the gated function; still service_role only',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.proacl IS NOT NULL
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'live_without_coords') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_coord_report()')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'dovec_coord_report') = 1
      AND COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.proacl IS NOT NULL
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'DOVEC_NOT_PUBLIC') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'auth.role()') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'public.is_admin()') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'dovec_projects_visible') = 0
                       AND strpos(pg_get_functiondef(p.oid), 'RETURN public.dovec_coord_report();') > 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_coord_status()')), false)
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL
                       AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND strpos(pg_get_functiondef(p.oid), 'RETURN public.dovec_coord_report();') > 0
                       AND strpos(pg_get_functiondef(p.oid), 'RETURN public.dovec_coord_status()') = 0
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_sync_coords()')), false)
    -- 1231-END
    -- 1202-BEGIN
    -- 20261202 onboarding_events: red until applied, never an error (to_regclass / catalogs / COALESCE).
    UNION ALL SELECT '20261202_onboarding_events','onboarding_events: RLS on; exactly oe_insert_public (INSERT, repeats the event list (11 in 20261202, 14 since 20261204) / 2 platforms / 64-char runtime) + oe_no_update + oe_no_delete; no client SELECT / UPDATE / DELETE / TRUNCATE; INSERT only on event, platform, runtime_version; no PUBLIC',
      COALESCE((SELECT c.relrowsecurity
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,UPDATE,DELETE,TRUNCATE')
                       AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,UPDATE,DELETE,TRUNCATE')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,UPDATE')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,UPDATE')
                       AND has_column_privilege('anon', c.oid, 'event', 'INSERT') AND has_column_privilege('authenticated', c.oid, 'event', 'INSERT')
                       AND has_column_privilege('anon', c.oid, 'platform', 'INSERT') AND has_column_privilege('authenticated', c.oid, 'platform', 'INSERT')
                       AND has_column_privilege('anon', c.oid, 'runtime_version', 'INSERT') AND has_column_privilege('authenticated', c.oid, 'runtime_version', 'INSERT')
                       AND NOT has_column_privilege('anon', c.oid, 'id', 'INSERT') AND NOT has_column_privilege('authenticated', c.oid, 'id', 'INSERT')
                       AND NOT has_column_privilege('anon', c.oid, 'created_at', 'INSERT') AND NOT has_column_privilege('authenticated', c.oid, 'created_at', 'INSERT')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)
                  FROM pg_class c WHERE c.oid = to_regclass('public.onboarding_events')), false)
      AND COALESCE((SELECT string_agg(policyname || ':' || cmd || ':' || permissive, ',' ORDER BY policyname)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'onboarding_events')
                   = 'oe_insert_public:INSERT:PERMISSIVE,oe_no_delete:DELETE:PERMISSIVE,oe_no_update:UPDATE:PERMISSIVE', false)
      AND COALESCE((SELECT with_check LIKE '%reoffer_existing_declined%' AND with_check LIKE '%''android''%' AND with_check LIKE '%length(runtime_version) <= 64%'
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'onboarding_events' AND policyname = 'oe_insert_public'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%''start_shown''%' AND pg_get_constraintdef(c.oid) LIKE '%''reoffer_existing_declined''%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.onboarding_events') AND c.conname = 'onboarding_events_event_check'), false)
    -- 1202-END
    -- 1203-BEGIN
    -- 20261203 purge_onboarding_events: red until applied, never an error (to_regprocedure / aclexplode / COALESCE).
    --     NOT in section G on purpose: G asserts authenticated CAN execute; this purge must be executable by nobody but
    --     its owner (the cron job). Derived from proacl, so a grant to ANY role (PUBLIC, anon, authenticated,
    --     service_role or another) turns it red. The JOB is QUERY 2's (this query stays free of cron).
    UNION ALL SELECT '20261203_onboarding_events_retention','purge_onboarding_events(interval): one overload, INVOKER, search_path public, owner postgres; EXECUTE held by no role but the owner (no PUBLIC / anon / authenticated / service_role); default 90 days; deletes created_at < cutoff',
      COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] AND p.proacl IS NOT NULL AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.purge_onboarding_events(interval)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = to_regprocedure('public.purge_onboarding_events(interval)')
                         AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'purge_onboarding_events') = 1
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.purge_onboarding_events(interval)')) LIKE '%p_older_than interval DEFAULT ''90 days''::interval%'
           AND pg_get_functiondef(to_regprocedure('public.purge_onboarding_events(interval)')) LIKE '%v_cut timestamptz := now() - p_older_than;%'
           AND pg_get_functiondef(to_regprocedure('public.purge_onboarding_events(interval)')) LIKE '%DELETE FROM public.onboarding_events WHERE created_at < v_cut;%', false)
    -- 1203-END
    -- 1204-BEGIN
    -- 20261204: the three Start-screen choice events, in BOTH places that hold the event list. The constraint and the
    -- policy keep their 20261202 names (so no E / Q3 row; the 1202 token keeps the rest). Red until applied, never an error.
    UNION ALL SELECT '20261204_onboarding_events_start_choice','onboarding_events: start_choice_signup / _signin / _guest allowed by onboarding_events_event_check AND repeated in oe_insert_public',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%''start_choice_signup''%' AND pg_get_constraintdef(c.oid) LIKE '%''start_choice_signin''%'
                       AND pg_get_constraintdef(c.oid) LIKE '%''start_choice_guest''%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.onboarding_events') AND c.conname = 'onboarding_events_event_check'), false)
      AND COALESCE((SELECT with_check LIKE '%''start_choice_signup''%' AND with_check LIKE '%''start_choice_signin''%' AND with_check LIKE '%''start_choice_guest''%'
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'onboarding_events' AND policyname = 'oe_insert_public'), false)
    -- 1204-END
    -- 1205-BEGIN
    -- 20261205 data jobs. Red until applied, never an error (to_regclass / to_regprocedure / aclexplode / COALESCE). Own facts only:
    -- (a) both tables: RLS on, ZERO policies, no anon/authenticated privilege (table or any column), service_role keeps it;
    -- (b) data_jobs_overview: EXECUTE held by nobody but the owner (record_data_job_run moved to the 1250 token when 20261250 replaced it with the seven-argument function);
    --     admin_data_jobs: authenticated yes, anon no; (c) the admin gate is the three-part shape and the overview reads cron's result ONLY for cron_sql
    --     (the stale / no_record arm order is the 1210 token's: 20261210 replaced the overview body);
    -- (d) no row is paused (20261210 made seven rows switchable: the 1210 H token owns that set).
    UNION ALL SELECT '20261205_data_jobs','data_jobs + data_job_runs: RLS on, 0 policies, no client privilege (table or column), service_role writes',
      COALESCE((SELECT bool_and(c.relrowsecurity) FROM pg_class c WHERE c.oid IN (to_regclass('public.data_jobs'), to_regclass('public.data_job_runs'))), false)
      AND to_regclass('public.data_jobs') IS NOT NULL AND to_regclass('public.data_job_runs') IS NOT NULL
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('data_jobs', 'data_job_runs')) = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.data_jobs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.data_jobs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('anon', to_regclass('public.data_job_runs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.data_job_runs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid IN (to_regclass('public.data_jobs'), to_regclass('public.data_job_runs')) AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')))
               AND has_table_privilege('service_role', to_regclass('public.data_jobs'), 'SELECT,INSERT,UPDATE,DELETE')
               AND has_table_privilege('service_role', to_regclass('public.data_job_runs'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    UNION ALL SELECT '20261205_data_jobs','data_jobs_overview: owner only; admin_data_jobs: authenticated yes, anon no; both owned by postgres',
      COALESCE(has_function_privilege('authenticated', to_regprocedure('public.admin_data_jobs()'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.admin_data_jobs()'), 'EXECUTE'), false)
      AND COALESCE((SELECT p.proacl IS NOT NULL AND NOT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
      AND COALESCE((SELECT bool_and(pg_get_userbyid(p.proowner) = 'postgres') FROM pg_proc p
                     WHERE p.oid IN (to_regprocedure('public.data_jobs_overview(timestamptz)'), to_regprocedure('public.admin_data_jobs()'))), false)
    UNION ALL SELECT '20261205_data_jobs','admin_data_jobs: DEFINER, all three functions pinned to search_path=public, three-part gate (uid null / anonymous session / not admin); overview reads cron.job_run_details only in the cron_sql arm, never return_message or command, and carries the attention key',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_data_jobs()')), false)
      AND COALESCE((SELECT bool_and(p.proconfig = ARRAY['search_path=public']) FROM pg_proc p
                     WHERE p.oid IN (to_regprocedure('public.data_jobs_overview(timestamptz)'), to_regprocedure('public.admin_data_jobs()'))), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_data_jobs()')) LIKE '%IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN%'
               AND pg_get_functiondef(to_regprocedure('public.admin_data_jobs()')) LIKE '%RAISE EXCEPTION ''ADMIN_ONLY'';%', false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%JOIN cron.job_run_details d ON d.jobid = j.jobid%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%WHERE dj.runner = ''cron_sql'' AND coalesce(d.start_time, d.end_time) >%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%d.return_message%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%j.command%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%net._http_response%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%''attention'', (j.state IN (''failed'', ''stale'') OR (j.state = ''inactive'' AND j.expected_every IS NOT NULL))%', false)
    UNION ALL SELECT '20261205_data_jobs','data_jobs: no row is paused (a pause is an admin act; the switchable set is the 1210 H token)',
      COALESCE((SELECT (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.data_jobs WHERE paused', false, true, '')))[1]::text = '0'
                 WHERE to_regclass('public.data_jobs') IS NOT NULL), false)
    -- 1205-END
    -- 1210-BEGIN
    -- 20261210 / 20261211 data jobs, release 2. Red until applied, never an error (to_regclass / to_regprocedure / aclexplode / COALESCE). Own facts only:
    -- (a) EXACTLY the seven switchable jobs (derived, so an eighth or a missing one reads red); (b) function grants: the admin switch authenticated yes /
    --     anon no and DEFINER, the gate service_role only, the pause helper service_role only, the watchdog owner only, the age function service_role only
    --     and DEFINER; (c) the two due() gates carry the pause clause; (d) the watchdog state table: RLS on, ZERO policies, no privilege for anyone but the owner;
    --     (e) the watchdog speaks to admins only, with the admin_alert type and the Data jobs tab in the push data;
    --     (f) data_jobs_overview's 20261210 body: INVOKER, search_path pinned, grace_over, the grace-gated stale arms in their order after paused,
    --     cron.job_run_details read only in the cron_sql arm, never return_message / command / net._http_response.
    -- 'exactly seven switchable jobs' RETIRED by 20261275 (ktff-follow-push is the eighth, owned by the 20261275 token): the seven below must still be switchable.
    UNION ALL SELECT '20261210_data_jobs_switches','the seven 1210 jobs stay switchable: duty-push, duyurular-fetch, gisekibris-feed, google-places-refresh, novest-images, sync-novest, weekend-digest',
      COALESCE((SELECT (xpath('/row/n/text()', query_to_xml('SELECT string_agg(key, '','' ORDER BY key) AS n FROM public.data_jobs WHERE switchable AND key IN (''duty-push'', ''duyurular-fetch'', ''gisekibris-feed'', ''google-places-refresh'', ''novest-images'', ''sync-novest'', ''weekend-digest'')', false, true, '')))[1]::text
                         = 'duty-push,duyurular-fetch,gisekibris-feed,google-places-refresh,novest-images,sync-novest,weekend-digest'
                 WHERE to_regclass('public.data_jobs') IS NOT NULL), false)
    UNION ALL SELECT '20261210_data_jobs_switches','data_jobs_overview (1210 body): INVOKER, search_path=public, grace_over; stale arms grace-gated, order inactive < paused < stale < no_record < second stale; cron.job_run_details only in the cron_sql arm, never return_message / command / net._http_response',
      COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_overview(timestamptz)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%(p_now > d.records_expected_from + d.expected_every) AS grace_over%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%JOIN cron.job_run_details d ON d.jobid = j.jobid%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) LIKE '%WHERE dj.runner = ''cron_sql'' AND coalesce(d.start_time, d.end_time) >%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%d.return_message%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%j.command%'
               AND pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')) NOT LIKE '%net._http_response%'
               AND strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.cron_active IS NOT DISTINCT FROM false THEN ''inactive''') > 0
               AND strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.cron_active IS NOT DISTINCT FROM false THEN ''inactive''')
                   < strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.paused THEN ''paused''')
               AND strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.paused THEN ''paused''')
                   < strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.expected_every IS NOT NULL AND j.l_key IS NULL AND j.grace_over THEN ''stale''')
               AND strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.expected_every IS NOT NULL AND j.l_key IS NULL AND j.grace_over THEN ''stale''')
                   < strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.l_key IS NULL THEN ''no_record''')
               AND strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.l_key IS NULL THEN ''no_record''')
                   < strpos(pg_get_functiondef(to_regprocedure('public.data_jobs_overview(timestamptz)')), 'WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN ''stale'''), false)
    UNION ALL SELECT '20261210_data_jobs_switches','admin_set_data_job_paused: DEFINER, authenticated yes, anon no, three-part gate; gate + pause helper: service_role only, INVOKER',
      COALESCE(has_function_privilege('authenticated', to_regprocedure('public.admin_set_data_job_paused(text,boolean,text)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.admin_set_data_job_paused(text,boolean,text)'), 'EXECUTE')
           AND (SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_data_job_paused(text,boolean,text)'))
           AND pg_get_functiondef(to_regprocedure('public.admin_set_data_job_paused(text,boolean,text)')) LIKE '%IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN%'
           AND pg_get_functiondef(to_regprocedure('public.admin_set_data_job_paused(text,boolean,text)')) LIKE '%RAISE EXCEPTION ''ADMIN_ONLY'';%'
           AND has_function_privilege('service_role', to_regprocedure('public.data_job_gate(text,text,text)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_job_gate(text,text,text)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.data_job_gate(text,text,text)'), 'EXECUTE')
           AND has_function_privilege('service_role', to_regprocedure('public.data_job_paused(text)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_job_paused(text)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.data_job_paused(text)'), 'EXECUTE')
           AND NOT (SELECT bool_or(p.prosecdef) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.data_job_gate(text,text,text)'), to_regprocedure('public.data_job_paused(text)'))), false)
    UNION ALL SELECT '20261210_data_jobs_switches','duty_push_due + weekend_digest_due: pause clause present, STABLE SQL, not client-callable',
      COALESCE(pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamptz)')) LIKE '%AND NOT public.data_job_paused(''duty-push'')%'
           AND pg_get_functiondef(to_regprocedure('public.weekend_digest_due(timestamptz)')) LIKE '%AND NOT public.data_job_paused(''weekend-digest'')%'
           AND (SELECT bool_and(p.provolatile = 's' AND NOT p.prosecdef) FROM pg_proc p
                 WHERE p.oid IN (to_regprocedure('public.duty_push_due(timestamptz)'), to_regprocedure('public.weekend_digest_due(timestamptz)')))
           AND NOT has_function_privilege('anon', to_regprocedure('public.duty_push_due(timestamptz)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.duty_push_due(timestamptz)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.weekend_digest_due(timestamptz)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.weekend_digest_due(timestamptz)'), 'EXECUTE'), false)
    UNION ALL SELECT '20261211_data_jobs_watchdog','data_jobs_alert_state: RLS on, 0 policies, no privilege for anon / authenticated / service_role (table or column)',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.data_jobs_alert_state')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_jobs_alert_state') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.data_jobs_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.data_jobs_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('service_role', to_regclass('public.data_jobs_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_jobs_alert_state') AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                                     OR has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))), false)
    UNION ALL SELECT '20261211_data_jobs_watchdog','data_jobs_watchdog: DEFINER, EXECUTE held by nobody but the owner; data_jobs_watchdog_age: DEFINER, service_role only',
      COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
      AND COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_watchdog_age()')), false)
      AND COALESCE(has_function_privilege('service_role', to_regprocedure('public.data_jobs_watchdog_age()'), 'EXECUTE')
               AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_jobs_watchdog_age()'), 'EXECUTE')
               AND NOT has_function_privilege('anon', to_regprocedure('public.data_jobs_watchdog_age()'), 'EXECUTE'), false)
    UNION ALL SELECT '20261211_data_jobs_watchdog','data_jobs_watchdog: admins only (profiles.role = admin), type admin_alert, push data screen admin / tab datajobs, 24 h and Monday 09:00 rules as code shapes (the text is owned by 20261218)',
      COALESCE(pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%FOR r IN SELECT id, push_token FROM profiles WHERE role = ''admin'' LOOP%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%jsonb_build_object(''screen'', ''admin'', ''tab'', ''datajobs'')%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%v_alerted < p_now - interval ''24 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%isodow FROM (p_now AT TIME ZONE ''Asia/Famagusta'')) = 1%', false)
    -- 1210-END
    -- 20261217: the admin-push send-once ledger. Registered ahead of the apply; red until it runs. Own facts: RLS on, zero policies,
    --   no privilege for anon / authenticated on the table or any column, service_role keeps its access, 13 columns, the request id
    --   is the primary key, and NO foreign key (an FK on auth.users / profiles breaks account deletion). The edge function writes
    --   notifications through the service client, so the 1066_notification_type writer count is NOT changed by this file.
    UNION ALL SELECT '20261217_admin_push_sends','admin_push_sends: RLS on, 0 policies, no anon/authenticated privilege (table or column), service_role writes, 13 columns, request_id primary key, no foreign key',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.admin_push_sends')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'admin_push_sends') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.admin_push_sends'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.admin_push_sends'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.admin_push_sends') AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')))
               AND has_table_privilege('service_role', to_regclass('public.admin_push_sends'), 'SELECT,INSERT,UPDATE,DELETE'), false)
      AND COALESCE((SELECT count(*) = 13 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.admin_push_sends') AND a.attnum > 0 AND NOT a.attisdropped), false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE 'PRIMARY KEY (request_id)%' FROM pg_constraint WHERE conrelid = to_regclass('public.admin_push_sends') AND conname = 'admin_push_sends_pkey'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.admin_push_sends') AND contype = 'f')
    -- 1218-BEGIN
    -- 20261218: the two admin alert pushes are English. Registered ahead of the apply; red until it runs (the accepted
    --   "registered ahead of the apply" pattern). It OWNS the text half that the 20261211 and 20261196 tokens used to assert
    --   in Turkish (retired there: one fact, one owner). The text is anchored to code shapes, the Turkish negative is paired
    --   with the English positives and with a control that the pattern matches Turkish at all. These are CREATE OR REPLACE of
    --   existing writers, so the 1066_notification_type writer count is NOT changed by this file (it stays 8).
    UNION ALL SELECT '20261218_admin_alerts_english','data_jobs_watchdog: English title Data jobs, words failed / stale / off, lines still / recovered / paused / resumed / still paused, no Turkish text left',
      COALESCE(pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%ttl        text := ''Data jobs'';%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%WHEN ''failed'' THEN ''failed'' WHEN ''stale'' THEN ''stale'' WHEN ''inactive'' THEN ''off'' ELSE v_state END;%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': still '' || v_word)%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': recovered'')%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': paused ('' || left(coalesce(v_note, ''''), 60)%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': resumed'')%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': still paused ('' || coalesce(to_char(v_pat AT TIME ZONE ''Asia/Famagusta'', ''DD.MM''), ''?'')%'
           AND 'hâlâ başarısız' ~* '(hâlâ|düzeldi|durduruldu|yeniden başladı|başarısız|sessiz|kapalı|Veri işleri|fotoğraf|onay bekliyor)'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) !~* '(hâlâ|düzeldi|durduruldu|yeniden başladı|başarısız|sessiz|kapalı|Veri işleri|fotoğraf|onay bekliyor)'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) !~ '[çğışöüâÇĞİŞÖÜ]', false)
    UNION ALL SELECT '20261218_admin_alerts_english','marketplace_photo_review_reminder: title Bandabuliya, body "<n> photo waiting for review" (n = 1) / "<n> photos waiting for review", no Turkish text left',
      COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%ttl := ''Bandabuliya'';%'
           AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%bdy := v_count || CASE WHEN v_count = 1 THEN '' photo waiting for review'' ELSE '' photos waiting for review'' END;%'
           AND '5 fotoğraf onay bekliyor' ~* '(hâlâ|düzeldi|durduruldu|yeniden başladı|başarısız|sessiz|kapalı|Veri işleri|fotoğraf|onay bekliyor)'
           AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) !~* '(hâlâ|düzeldi|durduruldu|yeniden başladı|başarısız|sessiz|kapalı|Veri işleri|fotoğraf|onay bekliyor)'
           AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) !~ '[çğışöüâÇĞİŞÖÜ]', false)
    -- 1218-END
    -- 1221-BEGIN
    -- 20261221: duty_push_due reads the clock 3 minutes ahead (+ interval '3 minutes' on the instant, BEFORE AT TIME ZONE). Registered ahead of the apply; red until it runs.
    -- The 20261210 token above keeps the pause clause / STABLE / ACL halves; this one owns the shift. pg_get_functiondef returns the LANGUAGE sql body as written (harness-checked on PG 18).
    UNION ALL SELECT '20261221_duty_push_shift_3min','duty_push_due: (p_at + interval ''3 minutes'') AT TIME ZONE Asia/Famagusta, pause clause, Thursday closing arm, not client-callable',
      COALESCE(pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamptz)')) LIKE '%(p_at + interval ''3 minutes'') AT TIME ZONE ''Asia/Famagusta''%'
           AND pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamptz)')) NOT LIKE '%p_at AT TIME ZONE%'
           AND pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamptz)')) LIKE '%AND NOT public.data_job_paused(''duty-push'')%'
           AND pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamptz)')) LIKE '%public.duty_thursday_closing_local() - interval ''30 minutes''%'
           AND NOT has_function_privilege('anon', to_regprocedure('public.duty_push_due(timestamptz)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.duty_push_due(timestamptz)'), 'EXECUTE'), false)
    -- 1221-END
    -- 1238-BEGIN
    -- 20261238: the weekend digest's cron command waits 60 s for pg_net's reply (behaviour of the job, not a named object) and the gate it calls is unchanged.
    -- The schedule is owned by the Q2 token '20261238_weekend_digest_shift_3min'. Registered ahead of the apply; red until it runs.
    UNION ALL SELECT '20261238_weekend_digest_shift_3min','weekend-digest cron command: net.http_post with timeout_milliseconds := 60000 (once), Vault lookup, gate call; weekend_digest_due keeps Friday / hour 17 / minute < 30 / run row / pause clause, not client-callable',
      COALESCE((SELECT count(*) FROM cron.job WHERE jobname = 'weekend-digest' AND command LIKE '%net.http_post(%' AND command LIKE '%timeout_milliseconds := 60000)%'
                  AND length(command) - length(replace(command, 'timeout_milliseconds', '')) = length('timeout_milliseconds')
                  AND command LIKE '%WHERE public.weekend_digest_due()%' AND command LIKE '%vault.decrypted_secrets%') = 1
           AND pg_get_functiondef(to_regprocedure('public.weekend_digest_due(timestamptz)')) LIKE '%extract(isodow FROM (p_at AT TIME ZONE ''Asia/Famagusta'')) = 5%'
           AND pg_get_functiondef(to_regprocedure('public.weekend_digest_due(timestamptz)')) LIKE '%extract(minute FROM (p_at AT TIME ZONE ''Asia/Famagusta'')) < 30%'
           AND pg_get_functiondef(to_regprocedure('public.weekend_digest_due(timestamptz)')) LIKE '%AND NOT public.data_job_paused(''weekend-digest'')%'
           AND NOT has_function_privilege('anon', to_regprocedure('public.weekend_digest_due(timestamptz)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.weekend_digest_due(timestamptz)'), 'EXECUTE'), false)
    -- 1238-END
    -- 1241-BEGIN
    -- 20261241 Döveç health watchdog. Registered ahead of the apply; red until it runs. Own facts: dovec_leads.status_changed_at is NOT NULL
    --   DEFAULT now() and the stamp trigger fires on INSERT or UPDATE OF status (row level, SECURITY INVOKER, EXECUTE owner only, search_path
    --   pinned); the state table has RLS on, zero policies and no privilege for anon / authenticated / service_role (table or column); the
    --   watchdog is DEFINER with pinned search_path and EXECUTE for the owner only; its body reads the five conditions, admins only, type
    --   admin_alert, push data screen admin / tab datajobs, the 24 h repeat and the status_changed_at failure window. dovec_leads itself keeps
    --   its 20261229 posture (token above). The job and its minutes are the Q2 token '20261241_dovec_health_watchdog'.
    --   1066_notification_type: this is the NINTH notification writer (the watchdog inserts one admin_alert row per admin); the count in that
    --   token goes 8 -> 9 in the same PR (Berke, 2026-11-13 rule).
    UNION ALL SELECT '20261241_dovec_health_watchdog','status_changed_at NOT NULL DEFAULT now(); stamp trigger BEFORE INSERT OR UPDATE OF status, INVOKER, owner-only EXECUTE; state table RLS on, 0 policies, no grants; watchdog DEFINER, owner-only EXECUTE, admins only, 24 h repeat, failure window on status_changed_at',
      COALESCE((SELECT a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = 'now()' AND a.atttypid = 'timestamptz'::regtype
                  FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                 WHERE a.attrelid = to_regclass('public.dovec_leads') AND a.attname = 'status_changed_at' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(tg.oid) LIKE 'CREATE TRIGGER dovec_leads_stamp_status BEFORE INSERT OR UPDATE OF status ON public.dovec_leads FOR EACH ROW EXECUTE FUNCTION%')
                      FROM pg_trigger tg WHERE NOT tg.tgisinternal AND tg.tgname = 'dovec_leads_stamp_status' AND tg.tgrelid = to_regclass('public.dovec_leads')), false)
      AND COALESCE((SELECT NOT p.prosecdef AND p.proacl IS NOT NULL AND p.proconfig = ARRAY['search_path=public']
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
                       AND pg_get_functiondef(p.oid) LIKE '%ELSIF NEW.status IS DISTINCT FROM OLD.status THEN%'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_leads_stamp_status()')), false)
      AND COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.dovec_health_alert_state')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_health_alert_state') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.dovec_health_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.dovec_health_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('service_role', to_regclass('public.dovec_health_alert_state'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.dovec_health_alert_state') AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                                     OR has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))), false)
      AND COALESCE((SELECT p.prosecdef AND p.proacl IS NOT NULL AND p.proconfig = ARRAY['search_path=public']
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.dovec_health_watchdog(timestamptz)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%FOR r IN SELECT id, push_token FROM profiles WHERE role = ''admin'' LOOP%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%jsonb_build_object(''screen'', ''admin'', ''tab'', ''datajobs'')%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%v_alerted < p_now - interval ''24 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%l.status_changed_at > p_now - interval ''24 hours''%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%IF s.last_run_at IS NULL THEN%'
           AND pg_get_functiondef(to_regprocedure('public.dovec_health_watchdog(timestamptz)')) LIKE '%NOT l.is_test%', false)
    -- 1241-END
    -- 1247-BEGIN
    -- 20261247 (eatery hours, additive): red until applied, never an error (to_regprocedure / aclexplode / COALESCE).
    UNION ALL SELECT '20261247_eatery_hours','eatery_partners.closed_on: date NULL, no default, no column ACL; clients cannot UPDATE it or opening_hours; still exactly the 2 policies',
      COALESCE((SELECT a.atttypid = 'date'::regtype AND NOT a.attnotnull AND a.attacl IS NULL FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'closed_on' AND NOT a.attisdropped), false)
      AND NOT EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = to_regclass('public.eatery_partners') AND a.attname = 'closed_on')
      AND COALESCE((SELECT NOT has_column_privilege('anon', c.oid, 'closed_on', 'UPDATE') AND NOT has_column_privilege('authenticated', c.oid, 'closed_on', 'UPDATE')
                           AND NOT has_column_privilege('authenticated', c.oid, 'opening_hours', 'UPDATE') AND has_column_privilege('anon', c.oid, 'closed_on', 'SELECT')
                      FROM pg_class c WHERE c.oid = to_regclass('public.eatery_partners')), false)
      -- eatery_partners policy-name set RETIRED by 20261271 (partner_off_hide is the third policy; one count, one owner)
    UNION ALL SELECT '20261247_eatery_hours','eatery_open_at(jsonb,date,timestamptz): one overload, INVOKER, STABLE, owner postgres, search_path public, pg_temp; EXECUTE held by no client role (no PUBLIC / anon / authenticated); Europe/Nicosia clock, close <= open crosses midnight, read-only',
      COALESCE((SELECT p.prosecdef = false AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') IS NOT DISTINCT FROM '', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'eatery_open_at') = 1
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) LIKE '%AT TIME ZONE ''Europe/Nicosia''%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) LIKE '%IF v_close <= v_open THEN%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) LIKE '%p_closed_on IS DISTINCT FROM v_date - 1%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) LIKE '%p_closed_on IS NOT DISTINCT FROM v_date%'
           AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) NOT LIKE '%UPDATE %' AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) NOT LIKE '%INSERT %' AND pg_get_functiondef(to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)')) NOT LIKE '%DELETE FROM%', false)
    UNION ALL SELECT '20261247_eatery_hours','admin_set_eatery_hours(uuid,jsonb): one overload, DEFINER, VOLATILE, owner postgres, search_path public, pg_temp; EXECUTE exactly authenticated; admin gate before the single UPDATE; refusals forbidden / invalid_partner / invalid_hours / all_closed / same_time',
      COALESCE((SELECT p.prosecdef = true AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') IS NOT DISTINCT FROM 'authenticated', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_set_eatery_hours') = 1
      AND COALESCE(position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)'))) > 0
           AND position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)'))) < position('UPDATE public.eatery_partners SET opening_hours' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')))
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')) LIKE '%MESSAGE = ''forbidden''%' AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')) LIKE '%MESSAGE = ''invalid_partner''%' AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')) LIKE '%MESSAGE = ''invalid_hours''%'
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')) LIKE '%MESSAGE = ''all_closed''%' AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_hours(uuid,jsonb)')) LIKE '%MESSAGE = ''same_time''%', false)
    UNION ALL SELECT '20261247_eatery_hours','admin_set_eatery_closed_on(uuid,date): one overload, DEFINER, VOLATILE, owner postgres, search_path public, pg_temp; EXECUTE exactly authenticated; admin gate before the single UPDATE; only NULL or today (Europe/Nicosia)',
      COALESCE((SELECT p.prosecdef = true AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') IS NOT DISTINCT FROM 'authenticated', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_set_eatery_closed_on') = 1
      AND COALESCE(position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)'))) > 0
           AND position('IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)'))) < position('UPDATE public.eatery_partners SET closed_on' IN pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')))
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')) LIKE '%MESSAGE = ''forbidden''%' AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')) LIKE '%MESSAGE = ''invalid_partner''%' AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')) LIKE '%MESSAGE = ''invalid_date''%'
           AND pg_get_functiondef(to_regprocedure('public.admin_set_eatery_closed_on(uuid,date)')) LIKE '%(now() AT TIME ZONE ''Europe/Nicosia'')::date%', false)
    -- 1247-END
    -- 1248-BEGIN
    -- 20261248 (the hidden ADA test kitchen): red until applied; closed_on read through to_jsonb so the token never errors before 1247. Inactive FOREVER; 24/7; no number; 4 fake items; no photos.
    UNION ALL SELECT '20261248_eatery_test_partner_data','ada-test-mutfak: INACTIVE, whatsapp, 24/7 (7 days 00:00-00:00), no phone / whatsapp / closure, adult_only and order_requires_account false, 4 items, no photos',
      COALESCE((SELECT p.is_active IS NOT DISTINCT FROM false AND p.order_method = 'whatsapp' AND p.phone IS NULL AND p.whatsapp IS NULL AND to_jsonb(p)->>'closed_on' IS NULL
                       AND p.adult_only IS NOT DISTINCT FROM false AND p.order_requires_account IS NOT DISTINCT FROM false
                       AND (SELECT count(*) FROM jsonb_each(p.opening_hours) d WHERE d.value IS NOT DISTINCT FROM '{"open": "00:00", "close": "00:00"}'::jsonb) = 7
                       AND (SELECT count(*) FROM jsonb_object_keys(p.opening_hours)) = 7
                       AND (SELECT count(*) FROM public.eatery_menu_items i WHERE i.partner_id = p.id) = 4
                       AND (SELECT count(*) FROM public.eatery_photos ph WHERE ph.partner_id = p.id) = 0
                  FROM public.eatery_partners p WHERE p.slug = 'ada-test-mutfak'), false)
    -- 1248-END
    -- 1249-BEGIN
    -- 20261249 (the closed-hours gate): applied LAST, in its own run, after the production OTA. PENDING BY DESIGN: green while its ledger row is absent
    -- (otherwise run A's QUERY 1 would be red and refuse the apply); once the row exists the body must carry the check, after order_not_supported and before adult_only.
    UNION ALL SELECT '20261249_eatery_order_hours_gate','create_eatery_order(uuid,jsonb,text,text): PENDING until 20261249 is applied; then DEFINER, EXECUTE exactly authenticated, eatery_closed refusal after order_not_supported and before the adult_only block, partner SELECT reads opening_hours + closed_on, no bypass for test orders',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261249_eatery_order_hours_gate.sql')
      OR (
      COALESCE((SELECT p.prosecdef = true AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'postgres'
                       AND p.proconfig @> ARRAY['search_path=public, pg_temp']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')), false)
      AND COALESCE((SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ','), '')
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)') AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') IS NOT DISTINCT FROM 'authenticated', false)
      AND COALESCE(position('MESSAGE = ''order_not_supported''' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) > 0
           AND position('MESSAGE = ''order_not_supported''' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) < position('MESSAGE = ''eatery_closed''' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')))
           AND position('MESSAGE = ''eatery_closed''' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) < position('IF v_partner.adult_only THEN' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')))
           AND position(E'IF public.eatery_open_at(v_partner.opening_hours, v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN\n    RAISE EXCEPTION USING ERRCODE = ''P0001'', MESSAGE = ''eatery_closed'';\n  END IF;' IN pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) > 0
           AND pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) LIKE '%p.adult_only, p.order_method, p.opening_hours, p.closed_on INTO v_partner%', false)
      -- the gate is unconditional: nothing between the order_not_supported raise and the eatery_closed raise may mention the previewer / tester / v_test
      AND COALESCE((SELECT position('MESSAGE = ''order_not_supported''' IN d) > 0 AND position('MESSAGE = ''eatery_closed''' IN d) > position('MESSAGE = ''order_not_supported''' IN d)
                           AND substr(d, position('MESSAGE = ''order_not_supported''' IN d), position('MESSAGE = ''eatery_closed''' IN d) - position('MESSAGE = ''order_not_supported''' IN d)) !~ '(is_previewer\(\)|is_order_tester\(|v_test)'
                      FROM (SELECT pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)')) AS d) x), false))
    -- 1249-END
    -- 1250-BEGIN
    -- 20261250 daily-health checks: the Data jobs push names WHAT failed. Registered ahead of the apply; red until it runs, never an error
    -- (to_regclass / to_regprocedure / COALESCE; the labels table is read through query_to_xml so a missing table reads false, not an error).
    -- It OWNS record_data_job_run (the 1205 token's clauses on the old six-argument signature were retired in the same commit: one fact, one owner).
    -- data_jobs_watchdog is an EXISTING notification writer, replaced not added, so the 1066_notification_type writer count is NOT changed.
    UNION ALL SELECT '20261250_daily_health_checks','data_job_check_labels: RLS on, 0 policies, no privilege for anon / authenticated / service_role (table or column), owned by postgres; data_job_runs.checks only on a failed run, validated',
      COALESCE((SELECT c.relrowsecurity AND pg_get_userbyid(c.relowner) = 'postgres' FROM pg_class c WHERE c.oid = to_regclass('public.data_job_check_labels')), false)
      AND to_regclass('public.data_job_check_labels') IS NOT NULL
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_job_check_labels') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.data_job_check_labels'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.data_job_check_labels'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('service_role', to_regclass('public.data_job_check_labels'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_job_check_labels') AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                                     OR has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))), false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%outcome = ''failed''%' AND pg_get_constraintdef(oid) LIKE '%data_job_checks_valid(checks)%'
                      FROM pg_constraint WHERE conrelid = to_regclass('public.data_job_runs') AND conname = 'data_job_runs_checks_check'), false)
      AND COALESCE((SELECT format_type(a.atttypid, a.atttypmod) = 'jsonb' FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_job_runs') AND a.attname = 'checks' AND NOT a.attisdropped), false)
      AND COALESCE((SELECT format_type(a.atttypid, a.atttypmod) = 'text' FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_jobs_alert_state') AND a.attname = 'last_checks' AND NOT a.attisdropped), false)
    UNION ALL SELECT '20261250_daily_health_checks','record_data_job_run (seven arguments, exactly one overload): service_role only, INVOKER, search_path public; spec + valid: service_role yes, anon / authenticated no, no PUBLIC; text: owner only; all owned by postgres',
      COALESCE((SELECT count(*) = 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'record_data_job_run'), false)
      AND COALESCE(has_function_privilege('service_role', to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), 'EXECUTE')
           AND has_function_privilege('service_role', to_regprocedure('public.data_job_check_spec()'), 'EXECUTE') AND has_function_privilege('service_role', to_regprocedure('public.data_job_checks_valid(jsonb)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_job_check_spec()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.data_job_check_spec()'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_job_checks_valid(jsonb)'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.data_job_checks_valid(jsonb)'), 'EXECUTE')
           AND NOT has_function_privilege('service_role', to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), 'EXECUTE')
           AND has_function_privilege('postgres', to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), 'EXECUTE'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid IN (to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'), to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)')) AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR a.grantee <> p.proowner AND pg_get_userbyid(a.grantee) <> 'service_role'))
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)') AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
      AND COALESCE((SELECT bool_and(pg_get_userbyid(p.proowner) = 'postgres' AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] AND p.proacl IS NOT NULL) FROM pg_proc p
                     WHERE p.oid IN (to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'), to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'))), false)
    UNION ALL SELECT '20261250_daily_health_checks','labels = spec codes, both directions (derived: no code without a label, no label without a code), spec has the closed shape (checks list ending in setup, every code with kinds / n / at / old)',
      COALESCE((SELECT (xpath('/row/a/text()', q.x))[1]::text = '0' AND (xpath('/row/b/text()', q.x))[1]::text = '0'
                       AND (xpath('/row/c/text()', q.x))[1]::text::int > 0 AND (xpath('/row/d/text()', q.x))[1]::text = 'true'
                  FROM (SELECT query_to_xml('SELECT (SELECT count(*) FROM public.data_job_check_labels l WHERE NOT jsonb_exists(public.data_job_check_spec()->''codes'', l.code)) AS a,'
                          || ' (SELECT count(*) FROM jsonb_object_keys(public.data_job_check_spec()->''codes'') k WHERE NOT EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE l.code = k)) AS b,'
                          || ' (SELECT count(*) FROM public.data_job_check_labels) AS c,'
                          || ' (SELECT (jsonb_typeof(s) = ''object'' AND (s->''checks''->>(jsonb_array_length(s->''checks'') - 1)) = ''setup'''
                          || ' AND (SELECT bool_and(jsonb_typeof(v) = ''object'' AND v ? ''kinds'' AND v ? ''n'' AND v ? ''at'' AND v ? ''old'') FROM jsonb_each(s->''codes'') e(k, v)))::text'
                          || ' FROM (SELECT public.data_job_check_spec() AS s) z) AS d', false, true, '') AS x
                         WHERE to_regclass('public.data_job_check_labels') IS NOT NULL AND to_regprocedure('public.data_job_check_spec()') IS NOT NULL) q), false)
    UNION ALL SELECT '20261250_daily_health_checks','data_jobs_watchdog: names the checks (checks text capped to the 300-character line, changed line, last_checks upsert); still SECURITY DEFINER, owner-only, admins only, no new notification writer',
      COALESCE(pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%(v_key || '': changed'')%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%data_job_checks_text(v_fchk[v_j], p_now, v_room - 3)%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%last_checks = excluded.last_checks%'
           AND pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LIKE '%FOR r IN SELECT id, push_token FROM profiles WHERE role = ''admin'' LOOP%'
           AND (SELECT count(*) FROM regexp_matches(pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')), 'INSERT INTO notifications', 'g')) = 1
           AND (SELECT p.prosecdef AND p.proacl IS NOT NULL AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                       WHERE p.oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)') AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
    -- 1250-END
    -- 1252-BEGIN
    -- 20261252 announcement_share_daily + bump_announcement_stat: red until applied, never an error (to_regclass / to_regprocedure / aclexplode / COALESCE).
    -- Table: RLS on; exactly ONE policy (admin-only SELECT); SELECT held by authenticated only; no write / TRUNCATE / REFERENCES / TRIGGER for anon or authenticated
    -- (table or column level); nothing for PUBLIC; the four anonymous columns and no fifth (the set IS the fact); no foreign key (history survives an announcement's deletion).
    UNION ALL SELECT '20261252_announcement_share_daily','announcement_share_daily: RLS on; exactly announcement_share_daily_select_admin (SELECT, PERMISSIVE, authenticated, is_admin()); authenticated SELECT only, anon nothing, no write grant, no PUBLIC; exactly the four anonymous columns; no FK; event CHECK holds the 15 events',
      COALESCE((SELECT c.relrowsecurity
                       AND has_table_privilege('authenticated', c.oid, 'SELECT')
                       AND NOT has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)
                  FROM pg_class c WHERE c.oid = to_regclass('public.announcement_share_daily')), false)
      AND COALESCE((SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY policyname)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'announcement_share_daily')
                   = 'announcement_share_daily_select_admin:SELECT:PERMISSIVE:{authenticated}', false)
      AND COALESCE((SELECT strpos(qual, 'is_admin') > 0 AND with_check IS NULL
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'announcement_share_daily' AND policyname = 'announcement_share_daily_select_admin'), false)
      AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.announcement_share_daily') AND a.attnum > 0 AND NOT a.attisdropped)
                   = 'announcement_id,day,event,n', false)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.announcement_share_daily') AND c.contype = 'f')
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%''share_whatsapp''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_telegram''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_viber''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_messenger''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_sms''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_whatsapp''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_telegram''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_viber''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_messenger''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_sms''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_view''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_store_ios''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_store_android''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_open_app''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''app_link_open''%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.announcement_share_daily') AND c.conname = 'announcement_share_daily_event_check'), false)
    -- Function: one overload; SECURITY DEFINER with a pinned search_path; EXECUTE for anon and authenticated, none for PUBLIC (a default ACL is not a revoke).
    -- Body: the existence check reads announcements (any state, DEFINER); the day is the Asia/Famagusta day; auth.uid() is never read (nothing may attach to a person).
    UNION ALL SELECT '20261252_announcement_share_daily','bump_announcement_stat(bigint,text): one overload, DEFINER, search_path pinned; EXECUTE anon + authenticated, no PUBLIC; no-op for unknown announcement; Famagusta day; no auth.uid()',
      COALESCE((SELECT p.prosecdef AND p.prorettype = 'void'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.bump_announcement_stat(bigint,text)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'bump_announcement_stat') = 1
      AND COALESCE((SELECT strpos(d, 'FROM public.announcements a WHERE a.id = p_id') > 0
                       AND strpos(d, 'Asia/Famagusta') > 0
                       AND strpos(d, 'auth.uid()') = 0
                       AND strpos(d, 'p_event NOT IN (') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.bump_announcement_stat(bigint,text)')) d) f), false)
    -- 1252-END
    -- 1253-BEGIN
    -- 20261253 partner names in the daily-health push: red until applied, never an error (to_regclass / to_regprocedure / COALESCE / query_to_xml).
    -- The spec flags item on exactly the six eatery codes (at on eatery_menu_old), label_item is set on exactly those six rows, the renderer reads only the
    -- display name of an ACTIVE partner, and the watchdog signature carries the item. No new policy, no new grant; data_jobs_watchdog is an EXISTING
    -- notification writer, replaced not added, so the 1066_notification_type writer count is NOT changed.
    -- data_job_item_name is a NEW function (pure text, no table), owner-only: EXECUTE for no role but postgres (no PUBLIC, anon, authenticated, service_role),
    -- INVOKER, pinned to search_path public. The renderer must call it (it carries no inline name cleaning of its own).
    UNION ALL SELECT '20261253_daily_health_item_names','item flag on exactly the 6 eatery codes, label_item on exactly those 6 rows (CHECK present), renderer reads only active partners and names them through data_job_item_name (owner-only, INVOKER, pinned), watchdog signature carries the item',
      COALESCE((SELECT (xpath('/row/a/text()', x))[1]::text = '6' AND (xpath('/row/b/text()', x))[1]::text = '6' AND (xpath('/row/c/text()', x))[1]::text = '0'
                  FROM (SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_attribute at WHERE at.attrelid = to_regclass('public.data_job_check_labels') AND at.attname = 'label_item' AND NOT at.attisdropped) THEN query_to_xml('SELECT (SELECT count(*) FROM jsonb_each(public.data_job_check_spec()->''codes'') e WHERE (e.value->>''item'')::boolean) AS a,'
                          || ' (SELECT count(*) FROM public.data_job_check_labels l WHERE l.label_item IS NOT NULL) AS b,'
                          || ' (SELECT count(*) FROM public.data_job_check_labels l WHERE (l.label_item IS NOT NULL) IS DISTINCT FROM coalesce((public.data_job_check_spec()->''codes''->l.code->>''item'')::boolean, false)) AS c', false, true, '') END AS x
                         WHERE to_regclass('public.data_job_check_labels') IS NOT NULL AND to_regprocedure('public.data_job_check_spec()') IS NOT NULL) q), false)
      AND COALESCE((SELECT (public.data_job_check_spec()->'codes'->'eatery_menu_old'->>'at')::boolean WHERE to_regprocedure('public.data_job_check_spec()') IS NOT NULL), false)
      AND to_regclass('public.data_job_check_labels') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_check_labels') AND c.conname = 'data_job_check_labels_label_item_check')
      AND COALESCE((SELECT strpos(d, 'public.eatery_partners') > 0 AND strpos(d, 'p.is_active') > 0 AND strpos(d, 'public.data_job_item_name(') > 0 AND strpos(d, 'regexp_replace') = 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)')) d) f), false)
      AND COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] AND p.proacl IS NOT NULL AND pg_get_userbyid(p.proowner) = 'postgres'
                           AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner)
                           AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                           AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE') AND has_function_privilege('postgres', p.oid, 'EXECUTE')
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_job_item_name(text)')), false)
      AND COALESCE((SELECT strpos(d, 'item') > 0 AND strpos(d, 'COLLATE "C"') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) d) f), false)
    -- 1253-END
    -- 1274-BEGIN
    -- 20261274 daily-health KTFF score codes: red until applied, never an error (to_regprocedure / to_regclass / COALESCE).
    UNION ALL SELECT '20261274_daily_health_ktff_scores','data_job_check_spec lists the ktff_scores check (before setup) and the codes ktff_score_missing + ktff_scores_could_not_run (kind ada, no n / at / old / item), and data_job_check_labels carries their two label rows; the validator accepts the KTFF item',
      COALESCE((SELECT jsonb_exists(public.data_job_check_spec()->'checks', 'ktff_scores')
                       AND (public.data_job_check_spec()->'checks'->>(jsonb_array_length(public.data_job_check_spec()->'checks') - 1)) = 'setup'
                       AND public.data_job_check_spec()->'codes'->'ktff_score_missing' = '{"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}'::jsonb
                       AND public.data_job_check_spec()->'codes'->'ktff_scores_could_not_run' = '{"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}'::jsonb
                       AND public.data_job_checks_valid('[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada"}]'::jsonb)
                WHERE to_regprocedure('public.data_job_check_spec()') IS NOT NULL AND to_regprocedure('public.data_job_checks_valid(jsonb)') IS NOT NULL), false)
      AND COALESCE((SELECT (xpath('/row/a/text()', x))[1]::text = '2'
                  FROM (SELECT query_to_xml('SELECT (SELECT count(*) FROM public.data_job_check_labels l WHERE l.code IN (''ktff_score_missing'', ''ktff_scores_could_not_run'')'
                          || ' AND l.label_item IS NULL AND l.label IN (''KTFF: match without score 6 h+'', ''KTFF scores: check could not run'')) AS a', false, true, '') AS x
                         WHERE to_regclass('public.data_job_check_labels') IS NOT NULL) q), false)
    -- 1274-END
    -- 1260-BEGIN
    -- 20261260 event_share_daily + bump_event_stat (a mirror of 20261252): red until applied, never an error (to_regclass / to_regprocedure / aclexplode / COALESCE).
    UNION ALL SELECT '20261260_event_share_daily','event_share_daily: RLS on; exactly event_share_daily_select_admin (SELECT, PERMISSIVE, authenticated, is_admin()); authenticated SELECT only, anon nothing, no write grant, no PUBLIC; exactly day,event,event_id,n; no FK; event CHECK holds the 15 events',
      COALESCE((SELECT c.relrowsecurity
                       AND has_table_privilege('authenticated', c.oid, 'SELECT')
                       AND NOT has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'INSERT,UPDATE,REFERENCES')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)
                  FROM pg_class c WHERE c.oid = to_regclass('public.event_share_daily')), false)
      AND COALESCE((SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY policyname)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_share_daily')
                   = 'event_share_daily_select_admin:SELECT:PERMISSIVE:{authenticated}', false)
      AND COALESCE((SELECT strpos(qual, 'is_admin') > 0 AND with_check IS NULL
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_share_daily' AND policyname = 'event_share_daily_select_admin'), false)
      AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.event_share_daily') AND a.attnum > 0 AND NOT a.attisdropped)
                   = 'day,event,event_id,n', false)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.event_share_daily') AND c.contype = 'f')
      AND COALESCE((SELECT TRUE
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_whatsapp''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_telegram''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_viber''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_messenger''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_sms''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_whatsapp''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_telegram''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_viber''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_messenger''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''share_missing_sms''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_view''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_store_ios''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_store_android''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''web_open_app''%'
                           AND pg_get_constraintdef(c.oid) LIKE '%''app_link_open''%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.event_share_daily') AND c.conname = 'event_share_daily_event_check'), false)
    UNION ALL SELECT '20261260_event_share_daily','bump_event_stat(uuid,text): one overload, DEFINER, search_path pinned; EXECUTE anon + authenticated, no PUBLIC; counts only approved / cancelled events; Famagusta day; no auth.uid()',
      COALESCE((SELECT p.prosecdef AND p.prorettype = 'void'::regtype
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND p.proacl IS NOT NULL
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.bump_event_stat(uuid,text)')), false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'bump_event_stat') = 1
      AND COALESCE((SELECT strpos(d, 'FROM public.events ev WHERE ev.id = p_id AND ev.status IN (''approved'', ''cancelled'')') > 0
                       AND strpos(d, 'Asia/Famagusta') > 0
                       AND strpos(d, 'auth.uid()') = 0
                       AND strpos(d, 'p_event NOT IN (') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.bump_event_stat(uuid,text)')) d) f), false)
    -- 1260-END
    -- 1261-BEGIN
    -- 20261261 event_going + the reminder ledger and run log: red until applied, never an error. No notifications writer: the 1066_notification_type writer count is NOT changed (reminders are push only).
    -- Tables: RLS on all three; event_going has exactly its three own-row policies (SELECT / INSERT / DELETE, authenticated) and authenticated holds SELECT, INSERT, DELETE only, anon nothing, no PUBLIC;
    -- the ledger and the run log have ZERO policies and no anon / authenticated privilege (table or column). Both foreign keys of event_going and of the ledger cascade.
    UNION ALL SELECT '20261261_event_going','event_going / event_reminder_sends / event_reminder_runs: RLS on; event_going = exactly event_going_{delete,insert,select}_own (authenticated), each with the own-row and the not-a-guest clause; authenticated SELECT+INSERT+DELETE only; ledger + runs: 0 policies, no app grant; FKs cascade',
      COALESCE((SELECT bool_and(c.relrowsecurity) AND count(*) = 3
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.event_going'), to_regclass('public.event_reminder_sends'), to_regclass('public.event_reminder_runs'))), false)
      AND COALESCE((SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY policyname)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going')
                   = 'event_going_delete_own:DELETE:PERMISSIVE:{authenticated},event_going_insert_own:INSERT:PERMISSIVE:{authenticated},event_going_select_own:SELECT:PERMISSIVE:{authenticated}', false)
      AND COALESCE((SELECT bool_and(position('is_anonymous_session' IN coalesce(qual, with_check)) > 0 AND position('auth.uid()' IN coalesce(qual, with_check)) > 0)
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going'), false)
      AND COALESCE((SELECT with_check LIKE '%approved%' AND with_check LIKE '%start_date%'
                      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going' AND policyname = 'event_going_insert_own'), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('event_reminder_sends', 'event_reminder_runs')) = 0
      AND COALESCE((SELECT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,DELETE')
                       AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'UPDATE,REFERENCES')
                  FROM pg_class c WHERE c.oid = to_regclass('public.event_going')), false)
      AND COALESCE((SELECT bool_and(NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                       AND NOT has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                       AND NOT has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.event_reminder_sends'), to_regclass('public.event_reminder_runs'))), false)
      AND COALESCE((SELECT bool_and(NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0))
                  FROM pg_class c WHERE c.oid IN (to_regclass('public.event_going'), to_regclass('public.event_reminder_sends'), to_regclass('public.event_reminder_runs'))), false)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.contype = 'f' AND c.confdeltype = 'c'
              AND c.conrelid IN (to_regclass('public.event_going'), to_regclass('public.event_reminder_sends'))
              AND c.confrelid IN ('auth.users'::regclass, to_regclass('public.events'))) = 4
    -- Functions: one overload each; the four client functions are DEFINER with a pinned path; EXECUTE anon + authenticated for count / counts / card, authenticated only for my_event_plans; the two helpers are owner-only INVOKER; no PUBLIC anywhere.
    -- Bodies: the 3+ rule, the 200-id slice, the caller-only plans, the hidden link and count once ended, the 06:00 Famagusta cut-off and the 20 h off-sale window.
    UNION ALL SELECT '20261261_event_going','event_going_count / _counts / my_event_plans / event_public_card (DEFINER, pinned, EXECUTE as designed) + event_listed_until / private.event_off_sale (owner-only, INVOKER); 3+ rule, own-plans-only, ended hides link + count, 06:00 Famagusta, 20 h window',
      COALESCE((SELECT count(*) = 4 AND bool_and(p.prosecdef AND p.proacl IS NOT NULL
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                       AND has_function_privilege('anon', p.oid, 'EXECUTE') IS NOT DISTINCT FROM (p.proname <> 'my_event_plans'))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.event_going_count(uuid)'), to_regprocedure('public.event_going_counts(uuid[])'),
                                                  to_regprocedure('public.my_event_plans()'), to_regprocedure('public.event_public_card(uuid)'))), false)
      AND COALESCE((SELECT count(*) = 2 AND bool_and(NOT p.prosecdef AND p.proacl IS NOT NULL
                       AND p.proconfig IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE cfg LIKE 'search_path=%')
                       AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                  FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.event_listed_until(public.events)'), to_regprocedure('private.event_off_sale(public.events)'))), false)
      AND (SELECT count(*) FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname IN ('event_going_count','event_going_counts','my_event_plans','event_public_card','event_listed_until'))
                                              OR (p.pronamespace = to_regnamespace('private') AND p.proname = 'event_off_sale')) = 6
      AND COALESCE((SELECT strpos(d, 'c.n >= 3') > 0 AND strpos(d, 'e.status IN (''approved'', ''cancelled'')') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.event_going_count(uuid)')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'HAVING count(*) >= 3') > 0 AND strpos(d, 'p_ids[1:200]') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.event_going_counts(uuid[])')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'g.user_id = (select auth.uid())') > 0 AND strpos(d, 'NOT (select public.is_anonymous_session())') > 0
                       AND strpos(d, 'e.status IN (''approved'', ''cancelled'')') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.my_event_plans()')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'CASE WHEN x.ended THEN NULL ELSE e.ticket_url END') > 0
                       AND strpos(d, 'CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END') > 0
                       AND strpos(d, 'e.status IN (''approved'', ''cancelled'')') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.event_public_card(uuid)')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'Asia/Famagusta') > 0 AND strpos(d, 'interval ''6 hours''') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('public.event_listed_until(public.events)')) d) f), false)
      AND COALESCE((SELECT strpos(d, 'cancelled') > 0 AND strpos(d, 'gisekibris') > 0 AND strpos(d, 'interval ''20 hours''') > 0
                  FROM (SELECT pg_get_functiondef(to_regprocedure('private.event_off_sale(public.events)')) d) f), false)
    -- 1261-END
    -- 1103: the Thursday closing time is SEASONAL. Winter 17:30 (push 17:00), summer 13:30.
    -- Changing it is a CREATE OR REPLACE that keeps the name: bump this token in the same commit.
    UNION ALL SELECT '1103_duty_push_famagusta','duty_thursday_closing_local() = 17:30 (winter); duty_push_due reads Asia/Famagusta',
      COALESCE(pg_get_functiondef(to_regprocedure('public.duty_thursday_closing_local()')) LIKE '%time ''17:30''%'
           AND pg_get_functiondef(to_regprocedure('public.duty_push_due(timestamp with time zone)')) LIKE '%Asia/Famagusta%', false)
    UNION ALL SELECT '0724_events_category_widen','events_category_check = final vocab (music+concert)',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='events_category_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%music%'
        AND pg_get_constraintdef(c.oid) ILIKE '%concert%')
    -- The widening keeps the constraint NAME, so E-constraint existence cannot see
    -- it. Without this token a DB still on the 500-char limit reads as OK, and the
    -- Gişe Kıbrıs import fails at insert time.
    --
    -- ⚠ THE 0830 TOKEN THAT LIVED HERE IS RETIRED (2026-09-20), NOT BUMPED. It
    -- asserted ILIKE '%2500%'. 20261037 moves both description caps to 3000, so it
    -- would have gone STALE/MISSING against a database that is exactly right — and
    -- keeping both would guarantee exactly ONE red row at all times, whichever side
    -- of the apply you are on, which is the known-stale row this file warns about
    -- three times. One fact, one owner; 20261037 owns the cap now.
    --
    -- BOTH constraints, because they are one change: events_description_check bounds
    -- the legacy text column and events_description_i18n_check bounds ->>'tr' and
    -- ->>'en' separately at the same number. Widening one and not the other still
    -- rejects the row that prompted the change, and the half-applied state is
    -- invisible to a token that only reads the first.
    --
    -- The 6000-byte TOTAL cap on the jsonb is asserted UNCHANGED on purpose: it is
    -- the thing that stops 3000+3000 bilingual rows arriving without anyone deciding
    -- that 9 locales x 3000 is the shape this column should grow into.
    --
    -- EXPECTED RED until 20261037 is applied — that is the point of registering it,
    -- not a defect.
    UNION ALL SELECT '1037_events_description_3000','description caps are 3000 on BOTH the text column and each jsonb key (total still 6000)',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='events_description_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%3000%')
      AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='events_description_i18n_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%3000%'
        AND pg_get_constraintdef(c.oid) ILIKE '%6000%'
        AND pg_get_constraintdef(c.oid) ILIKE '%jsonb_typeof%')
    -- events_status_check gains 'cancelled' (20261038). The constraint keeps its
    -- NAME, so section E is blind to it — and section E does not list this
    -- constraint at all, so before this token NOTHING in the report could see the
    -- events status vocabulary.
    --
    -- DERIVED as a whole SET, never "does it contain cancelled": that weaker form
    -- passes on a constraint that has quietly LOST 'rejected', which would break the
    -- admin moderation queue while reading green. If a sixth value is ever added
    -- legitimately, change the array here in the same commit and say why — that edit
    -- is the review moment a substring test never creates.
    --
    -- EXPECTED RED until 20261038 is applied — that is the point of registering it,
    -- not a defect.
    --
    -- ⚠ The first reading of the evidence here was WRONG and the correction is worth
    -- keeping: a probe of the five vanished rows' partner pages read only the HTTP
    -- STATUS, got 200 on all five, and concluded they were still live. A cancelled
    -- event keeps its page and still serves 200, so that probe could never have
    -- failed on the case it existed to detect. The pages' own "isCancelled" field
    -- reads TRUE on all five and FALSE on every readable feed row — which is what
    -- actually established that the five are cancelled and this vocabulary is needed.
    UNION ALL SELECT '1038_events_status_cancelled','events_status_check vocabulary is exactly draft/pending/approved/rejected/cancelled',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.events')
          AND c.conname = 'events_status_check')
      = ARRAY['approved','cancelled','draft','pending','rejected']
    -- Data migration, so it creates no named object at all and every other section
    -- is blind to it. If it was committed but never applied, the next Gişe Kıbrıs
    -- import matches nothing on the real key and INSERTS a duplicate of all 69 rows
    -- alongside the originals. import-gisekibris-events.mjs aborts on the same
    -- condition at runtime; this is the audit-time half of that guard.
    UNION ALL SELECT '0831_events_external_id_remap','zero synthetic gisekibris external_ids remain',
      NOT EXISTS(SELECT 1 FROM public.events
        WHERE source='gisekibris' AND external_id ~ '^gk-[0-9a-f]{12}$')
    -- NOT NULL is not a named constraint, so the E-constraint section is blind to it.
    -- Without this token a DB that never got the migration reads as OK, and a ragged
    -- upsert can silently NULL status again — which hides rows from every user,
    -- because the read policy is status='approved'. Default must stay 'draft':
    -- ev_guard_write rejects any non-admin INSERT whose status is not draft.
    UNION ALL SELECT '0901_events_status_not_null','events.status is NOT NULL, default still draft',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='events' AND column_name='status'
          AND is_nullable='NO' AND column_default LIKE '%draft%')
    -- ── 0902 capture. Three drift items this register could not see before, because
    -- it only checks what somebody remembered to add to it. All three are ABSENCE
    -- facts, which no existence section can express.
    -- ⚠ 'appointments.service_type is GONE' RETIRED 2026-08-31 by 20261004. It would
    -- have stayed GREEN forever — the column is absent because the whole TABLE is — and
    -- a token that can no longer fail is a decoration certifying nothing while looking
    -- like coverage. Removed rather than left to reassure.
    -- Resurrected by re-running 20260719_claim_evidence_and_guard AFTER the rename to
    -- business_verified. ADD COLUMN IF NOT EXISTS is not re-run-safe across a RENAME.
    UNION ALL SELECT '0902_capture_schema_drift','claim_requests.kteb_confirmed is GONE',
      NOT EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='claim_requests' AND column_name='kteb_confirmed')
    -- A 411-row snapshot of facilities with no CREATE anywhere in the repo. Unreachable
    -- only because RLS is on with zero policies — assert both halves of that.
    -- to_regclass, NOT ::regclass — the cast RAISES on a missing relation, and absence
    -- is the PASSING state here, so the cast would turn the whole drift check into a
    -- hard error the moment the migration succeeds.
    UNION ALL SELECT '0902_capture_schema_drift','facilities_backup_20260718 is gone',
      to_regclass('public.facilities_backup_20260718') IS NULL
    UNION ALL SELECT '0719_fix_signup','profiles_role_check allows home_service_provider',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='profiles_role_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%home_service_provider%')
    UNION ALL SELECT '0731_garages_directory','facilities_type_check allows garage',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='facilities_type_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%garage%')
    -- ── 0911 public health facilities. THREE tokens, all for the same reason: each
    -- one is a same-name DROP/ADD or a behaviour-only CREATE OR REPLACE, so the
    -- E-constraint and C-function sections see the NAME and cannot see the CHANGE.
    -- Without these, a database that never received this migration reads 100% OK.
    --
    -- (1) The 'draft' value. If this is missing, every seeded public-health row was
    -- rejected on insert — or, worse, somebody "fixed" the rejection by seeding
    -- 'pending' instead and quietly parked ~36 rows on the admin approval badge.
    UNION ALL SELECT '0911_facilities_public_health','facilities_status_check allows draft',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='facilities_status_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%draft%')
    -- (2) The claim guard's sector branch. A public facility has no owner to verify and
    -- nothing to sell; this is the only thing standing between a provider account with a
    -- tax number and ownership of Dr. Burhan Nalbantoğlu Devlet Hastanesi. It is invisible
    -- to the D-trigger section, which only checks that a trigger of that NAME exists.
    UNION ALL SELECT '0911_facilities_public_health','claim_requests_guard_insert refuses sector=public',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='claim_requests_guard_insert'
          AND pg_get_functiondef(p.oid) ILIKE '%public health facilities cannot be claimed%')
    -- (3) search_content matching name_official. Nobody local types the eponym, but the
    -- eponym is what is on the building and on the paperwork a newcomer is holding. If
    -- this reads false, searching "Dr Engin Arkan" returns nothing and the facility
    -- looks absent from ADA. Note this ALSO catches the towing arm being clobbered: a
    -- re-apply of the pre-0906 body would drop both at once.
    UNION ALL SELECT '0911_facilities_public_health','search_content matches facilities.name_official',
      (SELECT pg_get_functiondef('public.search_content(text,double precision,double precision)'::regprocedure)
         ILIKE '%f.name_official%')
    -- (4) The update guard's five new locks. facilities_guard_update is a DENY-LIST, so
    -- a new column is owner-writable the moment it is added. If this reads false, any
    -- provider can UPDATE their own row to sector='public' + a tier and become, as far
    -- as the routing screen is concerned, a state health facility. `sector` is checked
    -- as the sentinel — the five branches ship and are reverted together.
    UNION ALL SELECT '0911_facilities_public_health','facilities_guard_update locks sector/tier/parent/name_official',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='facilities_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%sector is admin-only%'
          AND pg_get_functiondef(p.oid) ILIKE '%parent_facility_id is admin-only%')
    -- And that the 0809 reminder lock SURVIVED the 0911 rewrite — the clobber this
    -- register exists to catch. Duplicated deliberately: 0809 has no token of its own.
    UNION ALL SELECT '0911_facilities_public_health','facilities_guard_update still locks featured_reminded_at',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='facilities_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%featured_reminded_at is admin-only%')
    -- (6) The seven live state hospitals are sector='public'. A DATA fact, not a schema
    -- one, so no existence section can see it — and it is the one that closes a hole that
    -- was open in production: all seven are status='active' with provider_id NULL, i.e.
    -- claimable by any provider account until claim_requests_guard_insert had a `sector`
    -- to key on. If this reads MISSING, section 6b of the migration never ran (or the
    -- rows were renamed) and TRNC's state hospitals are claim targets again.
    UNION ALL SELECT '0911_facilities_public_health','7 live state hospitals carry sector=public',
      (SELECT count(*) = 7 FROM public.facilities WHERE sector = 'public'
        AND name IN ('Dr. Burhan Nalbantoğlu Devlet Hastanesi','Gazimağusa Devlet Hastanesi',
                     'Girne Dr. Akçiçek Devlet Hastanesi','Girne Devlet Hastanesi',
                     'Lefke Cengiz Topel Hastanesi','Barış Ruh ve Sinir Hastalıkları Hastanesi',
                     'Acil Durum Hastanesi'))
    -- (7) The tier guarantee is exempted for ONE named row, not relaxed for all. Acil
    -- Durum Hastanesi has no published basamak (ministry page carries only a link; the
    -- hospital's own site states none), so its tier is honestly NULL. The exemption is
    -- written into the constraint definition as a literal id, which makes it visible to
    -- anyone reading \d facilities. If the `id = ` clause is gone while `tier IS NOT
    -- NULL` remains, someone either supplied the tier (fine — retire this token) or
    -- dropped the exemption and the row (not fine). If BOTH are gone, the guarantee was
    -- relaxed globally and every future public row may be tierless.
    -- (7) The tier enum carries 'unknown'. Acil Durum Hastanesi has no published basamak
    -- (ministry page carries only a link; the hospital's own site states none), so it is
    -- stored as a REAL value rather than NULL — NULL would be ambiguous between "never
    -- set", "not applicable" and "genuinely unknown", and this column feeds tier routing.
    -- A row-scoped CHECK exemption naming its uuid was considered and REJECTED: it would
    -- encode a data accident in the schema.
    UNION ALL SELECT '0911_facilities_public_health','facilities_tier_check allows unknown',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_tier_check'
        AND pg_get_constraintdef(oid) ILIKE '%unknown%')
    -- (8) …and the half-coupling stayed GLOBAL. If a literal id ever appears in this
    -- constraint, the rejected carve-out idea came back.
    UNION ALL SELECT '0911_facilities_public_health','public tier requirement is global, no uuid carve-out',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_public_tier_required_check'
        AND pg_get_constraintdef(oid) ILIKE '%tier IS NOT NULL%'
        AND pg_get_constraintdef(oid) NOT ILIKE '%id =%')
    -- (9) 'unknown' has not spread. EXACTLY ONE row may carry it, and Slice 2 reconciles
    -- ten more hospital-tier rows for which it is the easiest thing to type. No CHECK can
    -- express "at most one"; this token is the only thing that will notice.
    UNION ALL SELECT '0911_facilities_public_health','tier=unknown is still a one-off (exactly 1 row)',
      (SELECT count(*) = 1 FROM public.facilities WHERE tier = 'unknown')
    -- (10) The Girne duplicate stays HIDDEN. 91338177 and 7a1c598d are the same hospital;
    -- the duplicate is status='draft' (invisible, unclaimable, nothing destroyed) pending
    -- its own reviewed merge slice. If this reads false, two Girne hospitals are rendering
    -- in the directory again — or the row was deleted, which was explicitly not the plan.
    UNION ALL SELECT '0911_facilities_public_health','Girne duplicate 91338177 is still draft',
      (SELECT count(*) = 1 FROM public.facilities
        WHERE id = '91338177-85d8-4f38-8b0f-2c395638d2d4' AND status = 'draft')
    -- ── 0912 tokenised search + Slice 2. Same-name DROP/ADD and behaviour-only
    -- CREATE OR REPLACE throughout, so section E and C see the NAMES and not the CHANGES.
    UNION ALL SELECT '0912_search_tokenised','facilities_tier_check allows not_applicable',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_tier_check'
        AND pg_get_constraintdef(oid) ILIKE '%not_applicable%')
    -- THE alarm for this slice. If search_content reverted to substring matching, the
    -- function still exists, still runs, still returns rows — and quietly stops finding
    -- "Girne Devlet Hastanesi" and "Lefkoşa Devlet Hastanesi" again. Nothing else notices.
    UNION ALL SELECT '0912_search_tokenised','search_content matches by TOKEN, not substring',
      (SELECT pg_get_functiondef('public.search_content(text,double precision,double precision)'::regprocedure)
         ILIKE '%search_all_tokens%')
    -- Title-first ordering. Without it a pharmacy 49 km away outranks every hospital in
    -- the country, because unplaced rows sort last under distance-first.
    UNION ALL SELECT '0912_search_tokenised','search_content ranks title relevance above distance',
      (SELECT pg_get_functiondef('public.search_content(text,double precision,double precision)'::regprocedure)
         ILIKE '%search_token_hits(title, query) DESC%')
    -- The Turkish fold must cover the circumflex letters too (kâğıt, âlem) or the server
    -- and the client disagree on ordinary Turkish words.
    UNION ALL SELECT '0912_search_tokenised','search_fold covers Â Î Û as well as the base set',
      (SELECT public.search_fold('Kâğıt Îhsan Ûlker Çağla Gökçe İzmir ılık')
              = 'kagit ihsan ulker cagla gokce izmir ilik')
    -- ─── search_fold MUST STAY IMMUTABLE, AND NOTHING ELSE GUARDS THE MARKER ───
    --
    -- The token above proves the BEHAVIOUR. This one proves the DECLARATION, and they
    -- fail independently: a locale-aware rewrite can keep ılık → ilik working perfectly
    -- and still have to drop to STABLE, at which point nothing goes red, no user notices,
    -- and the only index path this search has is quietly closed. provolatile 'i' is the
    -- marker itself, read from pg_proc rather than inferred from the body.
    --
    -- WHY THE FUNCTION IS AN ENUMERATED translate() MAP AND NOT unaccent(), AND WHY THAT
    -- ARGUMENT SURVIVES EVEN IF IMMUTABILITY STOPS MATTERING:
    --
    --   YOU CAN READ translate's MAP AND KNOW WHAT IT DOES. 'İIıŞşĞğÇçÖöÜüÂâÎîÛû' ->
    --   'IIiSsGgCcOoUuAaIiUu' is nineteen pairs on one line, and every one of them is
    --   there because somebody typed it. unaccent() reads a rules file: its coverage is a
    --   property of a file on the server, so it has to be QUERIED to be known, and the
    --   answer can change under a Postgres upgrade with nothing in this repo to notice.
    --
    --   Measured 2026-09-13, and it caught us out in the reassuring direction: the default
    --   unaccent rules DO cover ı and İ — unaccent('Kıbrıs') = 'Kibris'. Both of us
    --   predicted they would not. The prediction being wrong is the argument: a dependency
    --   whose behaviour you can only learn by asking it is one you cannot reason about
    --   while writing the query.
    --
    --   The client's own fold (utils/searchFold.js) needed ı mapped EXPLICITLY for the
    --   mirror-image reason: it uses NFD + strip-combining-marks, a GENERAL algorithm,
    --   and U+0131 is its own base letter that no general rule can reach. Enumerated maps
    --   have no blind spots to discover; general algorithms do. Same fold, opposite
    --   failure modes, and the asymmetry is worth knowing before changing either.
    UNION ALL SELECT '0912_search_tokenised','search_fold is still declared IMMUTABLE (the GIN index path depends on it)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'search_fold' AND p.provolatile = 'i')
    -- ─── WHEN TO GIVE search_all_tokens AN INDEX, AND WHAT KIND ────────────────
    --
    -- Today: NONE, deliberately. search_all_tokens is STABLE (LIKE is collation-dependent)
    -- so it cannot be indexed at all, and every arm of search_content sequential-scans.
    -- That is correct at current size — measured 2026-09-13, as anon, which is what
    -- search_content sees since it is SECURITY INVOKER:
    --
    --   facilities 393 · places 42 · landmarks 38 · beaches 4 · towing 4 · home_services 1
    --   ~482 rows across all eight arms
    --
    -- A translate()+lower() per row over 482 rows is sub-millisecond. An index would take
    -- longer to plan than the scan takes to run.
    --
    -- ⚠ REVISIT AT ~50,000 ROWS IN ANY SINGLE ARM, or a measured search_content p95 above
    --   ~200ms. facilities would have to grow 127x, so the realistic trigger is a BULK
    --   IMPORT, not organic growth — which means it arrives suddenly rather than
    --   gradually, and nobody will be watching for it.
    --
    -- THE ANSWER THEN IS A GIN TRIGRAM INDEX ON search_fold(name), NOT A STORED COLUMN.
    -- The index is available precisely because search_fold is honestly IMMUTABLE (the
    -- token above). A stored normalized column maintained by trigger looks equivalent and
    -- is worse here: this repo uses DISABLE TRIGGER for backfills in three migrations, and
    -- a stored column silently goes stale for exactly those rows — producing MISSING
    -- SEARCH RESULTS, not errors, which is the facilities.area failure class again. The
    -- stored column only becomes the right answer if the fold ever stops being expressible
    -- as a pure function of the input.
    -- Both placeholder tiers are one-offs. No CHECK can express "at most one row"; Slices
    -- 3 and 4 reconcile ~27 more rows for which both values are the easiest thing to type.
    UNION ALL SELECT '0912_search_tokenised','tier=not_applicable is still exactly 1 row (Kronik)',
      (SELECT count(*) = 1 FROM public.facilities
        WHERE tier = 'not_applicable' AND id = 'a1b2c3d4-0001-4000-8000-000000000003')
    -- The two BNDH units keep their parent. If parent_facility_id is ever nulled they
    -- render as two more standalone hospitals in every list.
    UNION ALL SELECT '0912_search_tokenised','Thalassaemia + Radyasyon Onkoloji are parented to BNDH',
      (SELECT count(*) = 2 FROM public.facilities
        WHERE parent_facility_id = 'e83f3d1d-c0c0-4e68-993c-03a8164286c1')
    -- ── 0915 deed_type comment. A COMMENT creates no named object, so EVERY other
    -- section of this script is blind to it — this token is the only thing that can see
    -- whether the migration ran. It matters because the SUPERSEDED text tells the reader
    -- that parsing deed_type is "heuristic and unreliable", which was true of 101evler
    -- and is false of the Novest feed. A stale comment here does not fail loudly; it
    -- quietly talks the next person out of a rule that works.
    UNION ALL SELECT '0915_properties_deed_type_comment','properties.deed_type comment documents the anchored rule',
      (SELECT col_description(c.oid, a.attnum) ILIKE '%ANCHORED WHOLE-<li> MATCH%'
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = 'public' AND c.relname = 'properties'
          AND a.attname = 'deed_type' AND NOT a.attisdropped)
    -- ── 0916 Novest agency + seed teardown. Pure data: no named object anywhere, so
    -- nothing else in this script can see whether it ran. Two tokens because the two
    -- halves fail differently and both are silent.
    --
    -- (1) The agency row. If it is missing, the importer either aborts or writes
    -- agency_id NULL on all 88 rows — and a NULL agency_id renders a listing with no
    -- agency name, which is the one attribution the partner relationship requires.
    UNION ALL SELECT '0916_novest_agency_and_seed_teardown','Coldwell Banker Novest agency row exists and is active',
      (SELECT count(*) = 1 FROM public.estate_agencies
        WHERE id = '00000000-0000-4000-9000-000000000002' AND status = 'active')
    -- (2) The teardown. Seed rows carry source='seed-slice3', which props_select_public
    -- treats as a partner-feed bypass of the subscription paywall — so a surviving seed
    -- row is PUBLICLY READABLE fake data sitting alongside real listings, and it is
    -- invisible today only because the module flag is false. If this ever reads false
    -- after the flag flips, ten Unsplash listings are live in the app.
    UNION ALL SELECT '0916_novest_agency_and_seed_teardown','zero seed-slice3 listings remain',
      NOT EXISTS(SELECT 1 FROM public.properties
        WHERE source = 'seed-slice3' OR external_id LIKE 'SEED3-%')
    UNION ALL SELECT '0804_grooming_multi_category','service_types_values_check has grooming arm',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='facilities_service_types_values_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%grooming%')
    UNION ALL SELECT '0802_facilities_guard_garage_edit','facilities_guard_update has garage material lock',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='facilities_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%update_garage_facility%')
    UNION ALL SELECT '0808_facility_featured_tier','facilities_guard_update knows featured_requested_at',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='facilities_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%featured%')
    UNION ALL SELECT '0719_pin_definer_search_path','is_customer_blocked pinned search_path',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='is_customer_blocked'
          AND array_to_string(p.proconfig,',') ILIKE '%search_path%')
    UNION ALL SELECT '0810_change_request_content_filter','filter reuses contains_payment_solicitation',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_change_request_content'
          AND pg_get_functiondef(p.oid) ILIKE '%contains_payment_solicitation%')
    UNION ALL SELECT '0814_module_waitlist_generalize_check','module_waitlist_module_check is shape guard (not enum)',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='module_waitlist_module_check'
        AND pg_get_constraintdef(c.oid) NOT ILIKE '%homeServices%')
    UNION ALL SELECT '0815_questions_block_blocked_customers','insert questions policy blocks is_customer_blocked',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='questions'
        AND policyname='insert questions'
        AND with_check ILIKE '%is_customer_blocked%')
    UNION ALL SELECT '0818_preferred_language_nullable','profiles.preferred_language nullable + no default (unset = NULL, not code ''en'')',
      (SELECT is_nullable='YES' AND column_default IS NULL
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name='profiles' AND column_name='preferred_language')
    -- The three below close the drift-check gap on this session's most critical fixes:
    -- the two remaining unpinned SECURITY DEFINER functions, and the S1 signup
    -- allow-list (the token above only checks the unrelated home_service_provider role).
    UNION ALL SELECT '0719_pin_definer_search_path','my_provider_facility_ids pinned search_path',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='my_provider_facility_ids'
          AND array_to_string(p.proconfig,',') ILIKE '%search_path%')
    UNION ALL SELECT '0719_pin_definer_search_path','update_pharmacist_score pinned search_path',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='update_pharmacist_score'
          AND array_to_string(p.proconfig,',') ILIKE '%search_path%')
    -- Signup is customer-only (0827). Supersedes the 0719 allow-list token, which asserted
    -- ILIKE '%not in%organizer%' — that allow-list no longer exists, so it was permanently
    -- red against a function whose behaviour is exactly right.
    --
    -- ⚠ THESE CLAUSES SEE THE COMMENTS TOO. pg_get_functiondef() returns the ENTIRE
    -- definition, prose included, so a NOT ILIKE here forbids a word from the function's
    -- COMMENTS as much as from its code. The first version of 20260827 explained itself by
    -- naming the allow-list it replaced, putting "organizer" and "raw_user_meta_data" in its
    -- prose while both were absent from its code — and both clauses below read false on a
    -- correct function. It was re-applied with prose that avoids both words. If this token
    -- ever goes red, read the BODY before assuming the behaviour regressed: a reworded
    -- comment fails it identically to a reverted allow-list.
    --
    -- Three clauses, because no one of them is sufficient: 'customer' alone was true of the
    -- old version too; the absence of 'organizer' alone would pass on an empty function.
    -- Together they say: still writes customer, no longer knows the old roles, no longer
    -- reads client metadata at all.
    UNION ALL SELECT '0827_signup_customer_only','handle_new_user always inserts customer; role metadata is ignored entirely',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='handle_new_user'
          AND pg_get_functiondef(p.oid) ILIKE '%''customer''%'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%organizer%'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%raw_user_meta_data%')
    UNION ALL SELECT '0820_facilities_moderation_read_policy','facilities public read is moderation-gated (no USING(true))',
      (EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='facilities'
                AND policyname='public read live facilities'
                AND qual ILIKE '%hidden_at%' AND qual ILIKE '%active%')
       AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='facilities'
                AND policyname='Anyone can read facilities'))
    UNION ALL SELECT '0820_search_content_gate_facilities','search_content facilities arm filters status/hidden_at',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='search_content'
          AND pg_get_functiondef(p.oid) ILIKE '%f.hidden_at is null%')
    UNION ALL SELECT '0821_drop_providers_read_customer','profiles over-share policy removed (providers use get_customer_contacts RPC)',
      NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='profiles'
                AND policyname='providers read customer push token')
    UNION ALL SELECT '0922_drop_grooming_profile_overshare','profiles grooming over-share policy removed (twin of 0821; full-row read for any facility owner)',
      NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='profiles'
                AND policyname='owner read booking customer profile')
    -- DERIVED, not a name list. The 0821 drop shipped with a verification comment naming
    -- three expected SELECT policies when there were four, so the fourth (the grooming
    -- over-share) survived unnoticed for six weeks and was still live when found.
    -- Verified green 2026-08-27, immediately after 20260922 was applied: the live set is
    -- exactly owner read / admin read all / admin read profiles. Before the drop this
    -- token read 4 and went red, so it has been WATCHED failing and passing on real data —
    -- it is a check, not a decoration.
    -- A name check only ever catches the
    -- policy you already thought of; this counts what is actually there, so ANY new or
    -- returning SELECT policy on profiles fails the check and has to be looked at.
    -- Expected set: owner read, admin read all, admin read profiles.
    -- If you add a legitimate fourth, bump this number IN THE SAME COMMIT and say why.
    -- GAP CLOSED 2026-09-16 (slice 4), filed 2026-09-15. This counted cmd='SELECT' only.
    -- A policy written FOR ALL is stored with cmd='ALL' and grants SELECT just the same,
    -- so it moved this count by ZERO and read OK — a policy-count token blind to half the
    -- ways a policy can grant a read. Now counts SELECT *and* ALL.
    --
    -- permissive='PERMISSIVE' matters and is not noise: a RESTRICTIVE policy NARROWS
    -- access (profiles carries three of them, the 20260714 anon blocks), and failing this
    -- token because someone added a restriction would be backwards — it exists to catch
    -- over-sharing. Restrictive FOR ALL is therefore deliberately not counted.
    --
    -- Watched RED before being trusted, on real PostgreSQL 15.18 and 17.10: a 4th
    -- permissive SELECT policy takes it to 4, and so does a FOR ALL policy — which the
    -- old form of this token could not see at all.
    UNION ALL SELECT '0922_drop_grooming_profile_overshare','profiles has exactly 3 permissive SELECT/ALL policies (derived count, not a name list)',
      (SELECT count(*) FROM pg_policies
        WHERE schemaname='public' AND tablename='profiles'
          AND permissive='PERMISSIVE' AND cmd IN ('SELECT','ALL')) = 3
    -- ── 0923 server-side notifications. FOUR tokens. The functions' EXISTENCE is section
    -- C's job; none of what makes them SAFE is visible there.
    --
    -- (1) THE INJECTION CLOSURE, as a signature assertion. This is the point of 0923:
    -- insert_notification takes client-written p_title/p_body, so a customer with one
    -- appointment could write "ADA: your account is suspended, tap here" into a provider's
    -- inbox. notify_facility_owner takes an ENUM the server interprets. If anyone ever
    -- "helpfully" adds a p_title/p_body overload for flexibility, the channel reopens and
    -- every other check here still reads OK.
    UNION ALL SELECT '0923_server_side_notifications','notify_facility_owner takes p_kind, NOT client title/body',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_facility_owner'
          AND pg_get_function_arguments(p.oid) ILIKE '%p_kind%')
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_facility_owner'
          AND pg_get_function_arguments(p.oid) ILIKE '%p_title%')
    -- (2) The nine locales are real. A VALUES table of nine English rows would pass every
    -- existence check and silently un-localise every provider notification — which is
    -- exactly bug 3 (the client's dead read always fell back to English) coming back by
    -- another route. Two languages sampled, plus the unknown-language fallback.
    -- ⚠ Asserted by reading the function BODY, not by CALLING it. A direct
    -- `public.notify_owner_text(...)` here is resolved at parse time, so on any database
    -- that has not applied 0923 the whole of QUERY 1 dies with 42883 and every other
    -- migration's status becomes unreadable — while the likeliest run order is exactly
    -- "run verify_schema, see what is missing, then apply it." Same trap the 0910 tokens
    -- above document for has_column_privilege. The live call-and-compare version of this
    -- test lives in the migration's own verification block, which only ever runs after
    -- the apply, where it is safe.
    UNION ALL SELECT '0923_server_side_notifications','notify_owner_text is really localised (not English x9)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_owner_text'
          AND pg_get_functiondef(p.oid) ILIKE '%Yeni Randevu Talebi%'
          AND pg_get_functiondef(p.oid) ILIKE '%Neue Frage%'
          AND pg_get_functiondef(p.oid) ILIKE '%Νέα Ερώτηση%')
    -- (3) push_log is admin-read-only and has NO write policy — writes come only from the
    -- DEFINER functions, which bypass RLS. A stray INSERT policy would let any client
    -- forge delivery evidence, which is worse than having no log at all.
    UNION ALL SELECT '0923_server_side_notifications','push_log: RLS on, exactly 1 policy, admin SELECT only',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.push_log')), false)
      AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='public' AND tablename='push_log') = 1
      AND EXISTS(SELECT 1 FROM pg_policies
            WHERE schemaname='public' AND tablename='push_log'
              AND cmd='SELECT' AND qual ILIKE '%is_admin%')
    -- (4) The senders actually RECORD. push_log is what check-notify-health.mjs and any
    -- future delivery join read; a body that pushes without logging leaves the same blind
    -- spot 0923 exists to close, while sections A/C/F all still read OK.
    UNION ALL SELECT '0923_server_side_notifications','notify_facility_owner + notify_admins write push_log',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_facility_owner'
          AND pg_get_functiondef(p.oid) ILIKE '%INSERT INTO push_log%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_admins'
          AND pg_get_functiondef(p.oid) ILIKE '%INSERT INTO push_log%')
    UNION ALL SELECT '0824_place_moderation','content_reports_content_type_check admits place',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='content_reports_content_type_check'
        AND pg_get_constraintdef(c.oid) ILIKE '%place%')
    UNION ALL SELECT '0824_place_moderation','auto_hide_reported_content has place branch',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='auto_hide_reported_content'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE places%')
    UNION ALL SELECT '0824_place_moderation','check_place_content reuses contains_payment_solicitation',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_place_content'
          AND pg_get_functiondef(p.oid) ILIKE '%contains_payment_solicitation%')
    UNION ALL SELECT '0825_places_column_guards','places_guard_update locks featured_requested_at (4-column body)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='places_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%featured_requested_at%')
    UNION ALL SELECT '0826_place_claims','approve_place_claim is race-hardened (FOR UPDATE)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='approve_place_claim'
          AND pg_get_functiondef(p.oid) ILIKE '%FOR UPDATE%')
    UNION ALL SELECT '0827_places_featured_tier','places_guard_update trusted-write scoped to featured_requested_at only',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='places_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%trusted write may only%')
    -- Anchored on 'studentHub' (an identifier absent from both bodies pre-apply), NOT on
    -- 'explore' — the English/Spanish body templates already contain "explore"/"explorar",
    -- so an '%explore%' token would pass before the migration is applied (drift-blind).
    UNION ALL SELECT '0828_explore_waitlist','notify_module_waitlist allow-list has explore+studentHub',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_module_waitlist'
          AND pg_get_functiondef(p.oid) ILIKE '%studentHub%')
    UNION ALL SELECT '0828_explore_waitlist','module_notif_text name-map has explore+studentHub',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='module_notif_text'
          AND pg_get_functiondef(p.oid) ILIKE '%studentHub%')
    UNION ALL SELECT '0829_place_resubmit','places_guard_update honors the trusted_place_resubmit GUC',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='places_guard_update'
          AND pg_get_functiondef(p.oid) ILIKE '%trusted_place_resubmit%')

    -- ══ Slice 1: accommodation partner feed ═════════════════════════════════
    -- The four widened CHECKs KEEP THEIR NAMES, so section E (existence by name)
    -- cannot see the widening — a DB still on the old vocabulary reads as OK there.
    -- Each token below asserts the NEW value is actually in the constraint body.
    UNION ALL SELECT '0904_accommodation_partner_feed','properties_status_check widened (+delisted)',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='properties_status_check'
        AND pg_get_constraintdef(oid) ILIKE '%delisted%')
    -- Without this, a partner listing priced in USD fails at INSERT time.
    UNION ALL SELECT '0904_accommodation_partner_feed','properties_currency_check widened (+USD)',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='properties_currency_check'
        AND pg_get_constraintdef(oid) ILIKE '%USD%')
    -- Was a LIVE BUG: the CHECK allowed 5 regions while constants/regions.js REGIONS
    -- defines 7. A Novest listing in Lefke or Karpaz could not be inserted at all.
    UNION ALL SELECT '0904_accommodation_partner_feed','properties_district_check widened (+lefke,+karpaz)',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='properties_district_check'
        AND pg_get_constraintdef(oid) ILIKE '%lefke%'
        AND pg_get_constraintdef(oid) ILIKE '%karpaz%')
    UNION ALL SELECT '0904_accommodation_partner_feed','properties_price_period_check widened (+weekly,+yearly)',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='properties_price_period_check'
        AND pg_get_constraintdef(oid) ILIKE '%weekly%'
        AND pg_get_constraintdef(oid) ILIKE '%yearly%')

    -- agent_id must be NULLABLE — a partner listing has no agent. Section B only
    -- checks that a column EXISTS, so it is blind to the nullability change, and the
    -- whole feed import fails at INSERT without it.
    UNION ALL SELECT '0904_accommodation_partner_feed','properties.agent_id is nullable',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='properties'
          AND column_name='agent_id' AND is_nullable='YES')

    -- ── POLICY BODIES. Q3 counts policies; it cannot see what one SAYS. ──
    -- If this token is STALE, every partner listing is invisible to every user.
    UNION ALL SELECT '0904_accommodation_partner_feed','props_select_public has the partner-feed branch',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='properties'
        AND policyname='props_select_public' AND qual ILIKE '%source IS NOT NULL%')
    -- The LEFT JOIN is load-bearing: the previous INNER JOIN to estate_agents discards
    -- every feed row (agent_id IS NULL) BEFORE the source test runs. Mirroring the
    -- condition without the join change yields zero visible images and a blank gallery.
    UNION ALL SELECT '0904_accommodation_partner_feed','images_select_public uses LEFT JOIN (not INNER)',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='property_images'
        AND policyname='images_select_public' AND qual ILIKE '%LEFT JOIN%')
    -- Behaviour is identical with or without it (Postgres applies USING to the new row
    -- when WITH CHECK is absent). Registered so the protection stops being IMPLICIT:
    -- anyone later adding a WITH CHECK here for an unrelated reason would silently
    -- remove the guard that rejects agent_id=NULL laundering.
    UNION ALL SELECT '0904_accommodation_partner_feed','props_update_agent has an explicit WITH CHECK',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='properties'
        AND policyname='props_update_agent' AND with_check IS NOT NULL)
    -- Without this predicate ANY authenticated user can write under the partner/ prefix
    -- that is supposed to be service_role-only.
    UNION ALL SELECT '0904_accommodation_partner_feed','storage property_images_upload excludes partner/',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
        AND policyname='property_images_upload' AND with_check ILIKE '%partner%')
    -- ── 20261039. The 0904 token above owns "excludes partner/" and is left alone —
    -- one fact, one owner. THIS owns the two guards 0904 never had, and neither is
    -- visible to a policy-existence check: the policy kept its NAME through the
    -- rewrite, so QUERY 4 lists it either way and section E has no storage section
    -- at all.
    --
    -- Both halves, because each fails differently and both fail SILENTLY:
    --   • the uid pin is what stops one agent writing over another's listing photos;
    --   • the guest guard is what stops signInAnonymously() — one tap from a cold
    --     start, and in the `authenticated` role with a real auth.uid() — uploading
    --     arbitrary bytes to this project's storage. `auth.role() = 'authenticated'`
    --     does NOT exclude guests, which is exactly how the old policy admitted them.
    --
    -- The UPDATE policy is asserted too: INSERT alone leaves overwrite open on a
    -- bucket whose objects are addressable by path, which is the same hole through
    -- the back door.
    -- ── 20261040. THE BUCKET FLAG IS THE WHOLE FIX, and nothing else in this file
    -- can see it: `public` is a column on storage.buckets, not a named object, and a
    -- bucket flipped back to public serves object reads WITHOUT EVALUATING RLS — so the
    -- four policies below would still be present, still correct, and completely inert.
    -- That is the failure this token exists for, and it is silent: every avatar keeps
    -- rendering, for everyone, including the entire internet.
    --
    -- Measured before the fix (anon key only): list/avatars returned 4 folder names,
    -- each a user id, and the object GET returned 200 with NO apikey and NO
    -- Authorization header at all.
    --
    -- Four clauses, each failing differently:
    --   1. the bucket is private — without it the rest is decoration;
    --   2. four owner-scoped policies, DERIVED as a count so a fifth is a review moment;
    --   3. no row still holds a public URL — such a row renders as initials forever;
    --   4. the INSERT pins the uid and refuses guests, which is what stops one user
    --      replacing another's photo.
    -- ── 20261041. A DIFFERENT FACT FROM 1040's, and the split is the point. 1040 owns
    -- "the bucket is private and my four policies exist". THIS owns "and NOTHING ELSE
    -- reaches this bucket" — which is what 1040 could not see and what cost us: two
    -- dashboard-era policies, created outside every migration, were still granting what
    -- the four were written to deny. RLS is PERMISSIVE-OR; presence-of-mine can never
    -- prove absence-of-theirs.
    --
    -- Clause 2 is the general form and the one that outlives this incident: a permissive
    -- policy whose expression never mentions bucket_id applies to EVERY bucket while
    -- naming none, so any check that finds candidates by looking for the word 'avatars'
    -- is blind to it by construction. Zero such policies is the passing state.
    -- ── 20261042. THE BASELINE. 36 policies on storage.objects, and this is the first
    -- moment the repo can claim to know what they all are: 27 created by migrations and
    -- 9 that existed ONLY in the dashboard until 2026-09-21, captured verbatim.
    --
    -- A COUNT ALONE WOULD NOT BE ENOUGH and that is why there are three clauses: 36 can
    -- stay 36 while one policy vanishes and another appears. So the count is asserted,
    -- AND no unknown name may exist, AND no known name may be missing. The first is the
    -- cheap check; the second is the one that catches the next dashboard edit; the third
    -- catches a deletion that a replacement disguises.
    --
    -- ⚠ THE NAME LIST HERE IS THE POINT, NOT AN EXCEPTION TO THE DERIVE RULE. Elsewhere
    --   this file argues against asserting a remembered set — but a BASELINE is exactly
    --   the case where the set IS the fact being asserted. It was derived once, from
    --   pg_policies and from the migrations (anchored so commented-out CREATE POLICY
    --   statements do not count), reconciled to 36 disjoint names, and 20261042 carries
    --   the same list in its own DO block. Two copies, deliberately: this one is the
    --   standing check, that one is the apply-time gate.
    -- ── 20261043. The notice kind, and a CORRECTION to that file's own header.
    --
    -- ⚠ 20261043's header says the promo arm is unchanged — "not one character" — and
    --   asserts "BYTE-FOR-BYTE" and "all four promo requirements, each named". None of
    --   that is true of what it actually does:
    --     • it ADDED `route IS NULL` to the promo arm, so the arm was TIGHTENED. Safe —
    --       no promo ever carried a route, the column did not exist — but not unchanged.
    --     • its DO block asserts the promo arm with ONE substring, `link_url IS NOT
    --       NULL`. Dropping promo's `title_i18n IS NOT NULL` or `target_id IS NULL`
    --       would have passed it.
    --     • it proves promo can still be ACCEPTED and never that an invalid one is
    --       REFUSED, which a constraint accepting everything would also satisfy.
    --   The file is APPLIED and is NOT edited — amending an applied migration is what
    --   this project's ledger rule exists to prevent. The correction lives here and in
    --   supabase/verify_home_strip_pin.sql, which is the behavioural half: 9 rejection
    --   cases and 2 acceptance cases, in a transaction that rolls back.
    --
    -- This token is the STRUCTURAL half. It names every clause the two arms must carry,
    -- so the one-substring gap cannot recur here.
    UNION ALL SELECT '1043_home_strip_pin_notice','shape_check: promo keeps all 4 clauses, notice keeps all 5',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='home_strip_pin_shape_check'
        AND pg_get_constraintdef(oid) LIKE '%link_url IS NOT NULL%'
        AND pg_get_constraintdef(oid) LIKE '%title_i18n IS NOT NULL%'
        AND pg_get_constraintdef(oid) LIKE '%title_i18n IS NULL%'
        AND pg_get_constraintdef(oid) LIKE '%sponsor_name IS NULL%'
        AND pg_get_constraintdef(oid) LIKE '%route IS NOT NULL%'
        AND pg_get_constraintdef(oid) LIKE '%route IS NULL%')
      AND EXISTS(SELECT 1 FROM pg_constraint WHERE conname='home_strip_pin_kind_check'
        AND pg_get_constraintdef(oid) LIKE '%notice%')
      -- The route vocabulary never admits the three surfaces that are not for sale.
      AND EXISTS(SELECT 1 FROM pg_constraint WHERE conname='home_strip_pin_route_check'
        AND pg_get_constraintdef(oid) LIKE '%accommodation%'
        AND pg_get_constraintdef(oid) NOT LIKE '%''duty''%'
        AND pg_get_constraintdef(oid) NOT LIKE '%''emergency''%'
        AND pg_get_constraintdef(oid) NOT LIKE '%''health''%')
    -- ► BUMPED FROM 36 TO 39 BY 20261165 (the three vehicle_images_* policies), same commit; red until it applies.
    -- ► 39 → 38 BY 20261182 (vehicle_images_upload dropped: car photos go through the vehicle-photo function). Red until it applies.
    -- ► 38 → 41 BY 20261188 (the three admin-only dealer_intake_* policies on the private staging bucket). Red until it applies.
    -- ► 41 → 43 BY 20261183 (the two marketplace photos policies), same commit; red until it applies.
    -- ► 43 → 47 BY 20261264 (event-images: 2 dropped + 2 admin ones; place-submissions: insert / select / delete / admin_move). 20261265 swaps place_photos_upload for
    --   place_photos_admin_insert (47 stays 47), so the name list carries BOTH names and the 20261264 / 20261265 tokens own which one must exist. Red until it applies.
    -- ► 47 → 43 WHILE 20261268 (the undo of 20261264) is recorded and 20261264 is not: the six policies of 20261264 are gone and the old event-images pair is back
    --   (hence its two names below; 20261264 (c) owns their absence while it is applied). Derived from the ledger, so a second apply of 20261264 returns it to 47.
    UNION ALL SELECT '1042_capture_dashboard_storage_policies','storage.objects has exactly 47 policies (43 while 20261268 undoes 20261264), all named, none unknown, none missing',
      (SELECT count(*) FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects') = CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261268_undo_events_photos_security.sql') AND NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql') THEN 43 ELSE 47 END
      AND (SELECT count(*) FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects' AND permissive='PERMISSIVE') = CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261268_undo_events_photos_security.sql') AND NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql') THEN 43 ELSE 47 END
      AND (SELECT count(*) FROM pg_policies
             WHERE schemaname='storage' AND tablename='objects'
               AND policyname NOT IN (
                 'ad_images_admin_delete','ad_images_admin_insert','ad_images_admin_update',
                 'ad_images_public_read','event_images_admin_insert','event_images_admin_delete','place_submissions_insert','place_submissions_select','place_submissions_delete','place_submissions_admin_move','place_photos_admin_insert','avatars_delete_own',
                 'avatars_insert_own','avatars_read_authenticated','avatars_update_own',
                 'estate_agent_documents_owner_insert','place_photos_delete','place_photos_public',
                 'place_photos_upload','property_images_update_own','property_images_upload',
                 'provider_credentials_owner_delete','provider_credentials_owner_insert',
                 'provider_credentials_owner_select','provider_credentials_owner_update',
                 'provider_documents_owner_delete','provider_documents_owner_insert',
                 'provider_documents_owner_select','provider_documents_owner_update',
                 'towing_logos_admin_delete','towing_logos_admin_insert','towing_logos_admin_update',
                 'towing_logos_public_read',
                 'vehicle_images_delete','vehicle_images_select',
                 'marketplace photos upload own pending','marketplace photos read via row',
                 'dealer_intake_delete','dealer_intake_insert','dealer_intake_select',
                 'Providers manage own facility images','Public facility image read',
                 'estate_agent_documents_admin_read',
                 'property_images_delete','property_images_public','provider_credentials_admin_read',
                 'provider_documents_admin_read','public read event images',
                 'authenticated upload event images','organizer delete own event images')) = 0
    UNION ALL SELECT '1041_avatars_drop_dashboard_policies','exactly 4 policies reach avatars, none bucket-unscoped, the dashboard pair is gone',
      (SELECT count(*) FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects' AND permissive='PERMISSIVE'
          AND COALESCE(with_check, qual, '') ILIKE '%avatars%') = 4
      AND NOT EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects' AND permissive='PERMISSIVE'
          AND COALESCE(with_check, qual, '') NOT ILIKE '%bucket_id%')
      AND NOT EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='storage' AND tablename='objects'
          AND policyname IN ('Public avatar read','Users manage own avatar'))
    UNION ALL SELECT '1040_avatars_private','avatars bucket is PRIVATE, 4 owner-scoped policies, no row still holds a public URL',
      COALESCE((SELECT NOT public FROM storage.buckets WHERE id = 'avatars'), false)
      AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects' AND permissive='PERMISSIVE'
              AND policyname IN ('avatars_read_authenticated','avatars_insert_own',
                                 'avatars_update_own','avatars_delete_own')) = 4
      AND NOT EXISTS(SELECT 1 FROM public.profiles
            WHERE avatar_url LIKE '%/object/public/avatars/%')
      AND EXISTS(SELECT 1 FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects'
              AND policyname='avatars_insert_own'
              AND with_check ILIKE '%foldername%'
              AND with_check ILIKE '%uid%'
              AND with_check ILIKE '%is_anonymous_session%')
    UNION ALL SELECT '1039_property_images_owner_scoped','property-images writes pin the uid and refuse guests (INSERT + UPDATE)',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
        AND policyname='property_images_upload'
        AND with_check ILIKE '%foldername%'
        AND with_check ILIKE '%uid%'
        AND with_check ILIKE '%is_anonymous_session%')
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
        AND policyname='property_images_update_own'
        AND qual ILIKE '%foldername%'
        AND with_check ILIKE '%foldername%'
        AND with_check ILIKE '%is_anonymous_session%')

    -- The trigger must IGNORE last_seen_at (stamped on every row every sync run) and
    -- view_count. Section D only proves the trigger EXISTS; an unconditional body would
    -- pass there while making updated_at meaningless.
    -- building_age_band is a TEXT BAND ("6 - 10"), not an int — 101evler exposes a dropdown
    -- of ranges. Section B only proves the column EXISTS, so an earlier int version
    -- passes there while rejecting every real value the feed sends.
    UNION ALL SELECT '0904_accommodation_partner_feed','properties.building_age_band is text (a band, not a number)',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='properties'
          AND column_name='building_age_band' AND data_type='text')
    UNION ALL SELECT '0904_accommodation_partner_feed','structure_range_check excludes building_age_band',
      NOT EXISTS(SELECT 1 FROM pg_constraint
        WHERE conname='properties_structure_range_check'
          AND pg_get_constraintdef(oid) ILIKE '%building_age_band%')
    -- The DEFAULT is load-bearing twice over: it keeps the parked PropertySubmitScreen
    -- INSERT legal, AND it is what makes properties_feed_precision_check bite on an
    -- import that omits the column. If the default is missing, that trap never springs.
    UNION ALL SELECT '0904_accommodation_partner_feed','location_precision DEFAULT is ''exact''',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='properties'
          AND column_name='location_precision' AND column_default LIKE '%exact%')
    -- NULL-SAFETY. `location_precision = ''area''` alone evaluates to UNKNOWN on a NULL,
    -- and a CHECK PASSES on UNKNOWN — admitting the exact row it exists to reject. The
    -- IS NOT NULL guard is what makes it bite; assert the guard is really in the body.
    UNION ALL SELECT '0904_accommodation_partner_feed','feed_precision_check is NULL-safe',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='properties_feed_precision_check'
        AND pg_get_constraintdef(oid) ILIKE '%IS NOT NULL%')
    -- Nature and heritage places cannot be claimed. CREATE OR REPLACE adds no named
    -- object, so only a body token distinguishes the new definition from 20260826's.
    -- If this goes red the DB path is open again while the button stays hidden — the
    -- silent half of the asymmetry, which is the one that does not get reported.
    UNION ALL SELECT '0921_place_claims_category_guard','place claims refuse nature/heritage',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='place_claims_guard_insert'
          AND pg_get_functiondef(p.oid) ILIKE '%nature and heritage places cannot be claimed%')
    -- duty_list's natural key. Without it a chunked year-sized load (~5,100 rows) that
    -- gets re-run duplicates a year of health data SILENTLY, and duplicates render as
    -- separate pharmacies. If this goes red, the next roster load is unsafe to repeat.
    UNION ALL SELECT '0920_duty_list_idempotent_load','duty_list (duty_date, name) unique',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='duty_list_date_name_unique')
    -- Coordinates may not exist without recorded provenance. This is the "unverified
    -- stays NULL" rule made structural, so a tired hand cannot write shaky coordinates
    -- "to be tidied later". If it goes red, pins can be written from nowhere again —
    -- and the 387-row Nominatim seed becomes appliable, which is the whole hazard.
    UNION ALL SELECT '0919_facilities_geocode_provenance','coords require provenance',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_coords_need_provenance')
      AND EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_coords_both_or_neither')
    -- The geocode_source VOCABULARY. Section E now proves the constraint exists; only a
    -- body token can see whether it still admits the five values, because a widening is a
    -- same-name DROP/ADD. If a sixth value were slipped in — 'nominatim', say — the 387-row
    -- seed this whole provenance scheme exists to keep out becomes writable again.
    -- 'partner' and 'google_places' are the sentinels: the first and last added, so a
    -- truncated ARRAY loses one of them.
    -- Live rendering as postgres, 2026-09-02:
    --   CHECK (((geocode_source IS NULL) OR (geocode_source = ANY (ARRAY['osm'::text,
    --   'google_places'::text, 'manual'::text, 'provider'::text, 'partner'::text]))))
    UNION ALL SELECT '0919_facilities_geocode_provenance','geocode_source_check still admits all 5 values',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_geocode_source_check'
        AND pg_get_constraintdef(oid) ILIKE '%partner%'
        AND pg_get_constraintdef(oid) ILIKE '%google_places%'
        AND pg_get_constraintdef(oid) ILIKE '%provider%')
    -- The geocode_tier RANGE.
    -- ⚠ MATCHED ON '>= 1' AND '<= 3', NEVER ON 'BETWEEN'. The migration writes
    --   `geocode_tier BETWEEN 1 AND 3`, but Postgres NORMALISES that away — the live
    --   rendering read as postgres on 2026-09-02 is:
    --     CHECK (((geocode_tier IS NULL) OR ((geocode_tier >= 1) AND (geocode_tier <= 3))))
    --   A token phrased from the migration FILE would look correct, ship, and sit
    --   permanently red against a perfectly healthy database — the same
    --   frame-of-reference failure as the tgargs token this file already documents.
    --   Written from the rendering, not the file.
    UNION ALL SELECT '0919_facilities_geocode_provenance','geocode_tier_check is still 1..3',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conname='facilities_geocode_tier_check'
        AND pg_get_constraintdef(oid) ILIKE '%>= 1%'
        AND pg_get_constraintdef(oid) ILIKE '%<= 3%')
    -- The geocode_corroboration VOCABULARY. This column has NO CHECK — the vocabulary has
    -- only ever been prose in a COMMENT — so there is no constraint to read and
    -- col_description is the only surface that can see it. A COMMENT creates no named
    -- object, so every other section of this file is blind to it.
    -- Deliberately asserts values present in BOTH 20260919's text and 20261005's, so it is
    -- green whether or not 1005 has been applied; the 1005 token below owns 'name_match'.
    -- visual_satellite is the sentinel that matters: it carries the MANDATORY-for-tier-3
    -- rule, which is the half a careless rewrite drops.
    UNION ALL SELECT '0919_facilities_geocode_provenance','geocode_corroboration vocabulary is documented',
      (SELECT col_description(c.oid, a.attnum) ILIKE '%visual_satellite%'
          AND col_description(c.oid, a.attnum) ILIKE '%address_town%'
          AND col_description(c.oid, a.attnum) ILIKE '%phone_exchange%'
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = 'public' AND c.relname = 'facilities'
          AND a.attname = 'geocode_corroboration' AND NOT a.attisdropped)
    -- 20261005 adds name_match to that vocabulary. EXPECTED RED until the migration is
    -- applied — that is the point of registering it, not a defect.
    UNION ALL SELECT '1005_geocode_corroboration_name_match','geocode_corroboration documents name_match',
      (SELECT col_description(c.oid, a.attnum) ILIKE '%name_match%'
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = 'public' AND c.relname = 'facilities'
          AND a.attname = 'geocode_corroboration' AND NOT a.attisdropped)
    -- checkins joined the notify path. Its ENTRY POINT is ungated (the Check-in button
    -- sits on a live place profile), so signups accumulate from the next OTA onward
    -- whether or not this migration was ever applied — the module_waitlist CHECK is only
    -- a shape guard. If this goes red, those signups are silently un-notifiable, and the
    -- failure surfaces on the one day it matters: launch day.
    UNION ALL SELECT '0918_notify_waitlist_add_checkins','notify path covers checkins',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_module_waitlist'
          AND pg_get_functiondef(p.oid) ILIKE '%checkins%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='module_notif_text'
          -- BOTH tables, deliberately: the whitelist alone yields a NULL title and a blast
          -- that dies on notifications.title NOT NULL. Buradayım proves the per-language
          -- row, Check-ins proves the English fallback the other 7 locales resolve to.
          AND pg_get_functiondef(p.oid) ILIKE '%Buradayım%'
          AND pg_get_functiondef(p.oid) ILIKE '%Check-ins%')
    -- The Ev Hizmetleri display name. CREATE OR REPLACE creates NO named object, so the
    -- rename is invisible to every other section of this file — the function keeps its
    -- name, signature and owner whichever set of strings is inside it. Only a body token
    -- can tell the new names from the old.
    --
    -- ⚠ THE NEGATIVES ARE THE LOAD-BEARING HALF, because a POSITIVE CANNOT SEE A
    --   HALF-APPLIED PASTE. There are two VALUES tables — nine per-language rows and an
    --   English fallback — and a paste that lands the first but not the second still
    --   contains both new names, so both positives below would pass while the seven
    --   locales with no row of their own quietly resolve to "Home Services". A blast that
    --   reads correctly in Turkish and ships the old name to everyone else.
    --
    -- ⚠ AND THE NEGATIVES ARE ANCHORED TO A TUPLE, NOT TO THE BARE WORDS.
    --   pg_get_functiondef RETURNS THE COMMENTS. `NOT ILIKE '%Home Services%'` would
    --   forbid the PHRASE anywhere in the definition, so the day someone writes "renamed
    --   from Home Services" in a comment above these tables, this token goes red against a
    --   database that is exactly right — and the only way to green it would be to delete
    --   the comment explaining the rename. This repo has already shipped that bug once, on
    --   the '%appointments%' token. A tuple with its quotes and commas is a CODE SHAPE; no
    --   prose contains it.
    UNION ALL SELECT '1015_home_services_rename','module_notif_text carries the renamed Ev Hizmetleri',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='module_notif_text'
          -- positives: both tables were reached
          AND pg_get_functiondef(p.oid) ILIKE '%Tadilat · Bakım · Onarım%'
          AND pg_get_functiondef(p.oid) ILIKE '%Renovation · Maintenance · Repair%'
          -- negatives: neither old tuple survives. Top one is the per-language row, bottom
          -- one the English fallback; each catches the half-paste the other cannot.
          AND pg_get_functiondef(p.oid) NOT LIKE '%(''homeServices'',''English'',''Home Services'')%'
          AND pg_get_functiondef(p.oid) NOT LIKE '%(''homeServices'',''Home Services'')%')
    -- The notify path must know every module that can collect signups. CREATE OR REPLACE
    -- adds no named object, so only a body token can tell the new lists from the old.
    -- If this goes red, a module's waitlist can be filled but never notified.
    UNION ALL SELECT '0909_notify_waitlist_add_modules','notify path covers explore/studentHub/towing',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_module_waitlist'
          AND pg_get_functiondef(p.oid) ILIKE '%studentHub%'
          AND pg_get_functiondef(p.oid) ILIKE '%towing%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='module_notif_text'
          AND pg_get_functiondef(p.oid) ILIKE '%Çekici%')
    -- towing_companies.is_active DEFAULTs to FALSE — a deliberate inversion (see the
    -- migration header). No new named object, so nothing but the default value itself
    -- can detect a revert. If this goes red, rows will start publishing themselves on
    -- omission and become publicly searchable before the module launches.
    UNION ALL SELECT '0907_towing_is_active_default_false','towing_companies.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='towing_companies'
          AND column_name='is_active' AND column_default = 'false')
    -- home_strip_pin.is_active DEFAULTs to FALSE, the same deliberate inversion for the
    -- same reason. A revert here is worse than towing's: this table can carry a PAID
    -- promo, so a row that publishes itself on omission is a sponsored card appearing on
    -- every user's home screen before anyone decided it should. No named object changes
    -- when the default does, so nothing but the value itself can detect it.
    UNION ALL SELECT '1007_home_strip_pin','home_strip_pin.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='home_strip_pin'
          AND column_name='is_active' AND column_default = 'false')
    -- ── 1017 student tasks. Read through the catalogs only: naming public.student_tasks
    --    directly would fail at plan time on a database that has not applied 1017 and take
    --    the whole report down with it.
    -- (1) The is_active inversion again. No named object changes when a default does.
    UNION ALL SELECT '1017_student_tasks','student_tasks.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='student_tasks'
          AND column_name='is_active' AND column_default = 'false')
    -- (2) The language key. The app stores 'Turkish', never 'tr' — an ISO-keyed CHECK
    --     would load rows no client can find, and every task would read as pending. The
    --     constraint NAME survives such a rewrite, so section E cannot see it.
    UNION ALL SELECT '1017_student_tasks','student_task_i18n_lang_check = full names, no ISO codes',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='student_task_i18n_lang_check'
        AND pg_get_constraintdef(c.oid) LIKE '%''Turkish''%'
        AND pg_get_constraintdef(c.oid) LIKE '%''Persian''%'
        AND pg_get_constraintdef(c.oid) NOT LIKE '%''tr''%'
        AND pg_get_constraintdef(c.oid) NOT LIKE '%''en''%')
    -- (3) DERIVED policy counts. One read policy each; a second is almost certainly a write
    --     policy, which makes content only postgres should author client-writable.
    UNION ALL SELECT '1017_student_tasks','student_tasks + student_task_i18n: exactly 1 policy each, SELECT to authenticated',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='student_tasks') = 1
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='student_task_i18n') = 1
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public'
        AND tablename IN ('student_tasks','student_task_i18n')
        AND (cmd <> 'SELECT' OR roles <> '{authenticated}'::name[]))
    -- ── 1022 profiles coupling CHECKs, hand-applied 2026-09-15. Section E lists both NAMES
    --    under 1001, and a name survives every rewrite — including a re-run of 20261001, whose
    --    DROP IF EXISTS / ADD restores the forms that pass on UNKNOWN and succeeds silently.
    --    So the student_level coupling is compared to production's catalog text character for
    --    character. pg_get_constraintdef appends " NOT VALID" to an unvalidated CHECK, so
    --    equality also proves it is validated.
    --    ⚠ SPLIT 2026-09-20 by 20261027. This token asserted BOTH couplings. The
    --    INSTITUTION one is dropped with institution_id, so that clause would have sat
    --    STALE/MISSING forever against a database that is exactly right — and this file
    --    records twice what one known-stale row does to the reader's attention. The
    --    student_level half is untouched by 20261027 and is entirely 22's own: a
    --    20261001 re-run still restores the form that passes on UNKNOWN, which is the
    --    failure this token exists for. Split, not deleted, and not bumped.
    UNION ALL SELECT '1022_profiles_coupling_checks_null_safe','profiles_student_level_coupling_check keeps 22''s null guard (exact text)',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.profiles'::regclass
        AND conname='profiles_student_level_coupling_check'
        AND pg_get_constraintdef(oid) = 'CHECK (((student_level IS NULL) OR ((resident_status IS NOT NULL) AND (resident_status = ''student''::text))))')

    -- ══ the affiliation leaves profiles (20261027) ══════════════════════════
    -- Sections B/C/D/E/F lost seventeen registrations in the same commit, so they are
    -- blind to this by construction: an object that is gone on purpose cannot be checked
    -- by a list that no longer names it. Only a token can assert the ABSENCE, and only a
    -- token can assert the two things that must SURVIVE the drop.
    --
    --   1. The five columns are gone. DERIVED, so a sixth affiliation column added later
    --      and then dropped would also register here rather than slipping past a list.
    --   2. mirror_profile_affiliation is gone, function and trigger both.
    --   3. ⚠ check_profile_study_years() SURVIVES and is still bound to student_education.
    --      One function, two triggers: 20261027 drops the profiles one only. Dropping the
    --      function — the obvious move when its name says `profile` — would silently take
    --      the future-end-year rule off student_education, and nothing else checks that
    --      rule at write time.
    --   4. ⚠ student_education.mirror_owned SURVIVES. Inert after the trigger goes, but
    --      the shipped client SELECTs it (utils/education.js:34) and WRITES it
    --      (ProfileScreen.js:399 — the opt-in switch), so dropping it 42703s every
    --      enrolment read and the consent control. Asserted POSITIVELY so removing it has
    --      to be a deliberate act with this clause to delete.
    UNION ALL SELECT '1027_drop_profile_affiliation','the five affiliation columns and the mirror are gone; the year rule and mirror_owned survive',
      NOT EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='profiles'
          AND column_name IN ('institution_id','study_start_year','study_end_year',
                              'subject_id','student_listing_opt_in'))
      AND to_regprocedure('public.mirror_profile_affiliation()') IS NULL
      AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.profiles')
        AND tgname='mirror_profile_affiliation' AND NOT tgisinternal)
      AND to_regprocedure('public.check_profile_study_years()') IS NOT NULL
      AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.student_education')
        AND tgname='check_student_education_years' AND NOT tgisinternal)
      AND EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='student_education' AND column_name='mirror_owned')
    -- ── 1024 student affiliation. Catalogs only: naming public.subjects directly would fail
    --    at plan time on a database that has not applied 1024 and take the report down.
    -- (1) THE PRIVACY DEFAULT. A reverted DEFAULT creates no named object, and once a
    --     student list exists it means every write that omits the column LISTS the user.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "profiles.student_listing_opt_in NOT NULL DEFAULT false".
    --   the column is dropped; the opt-in is per-enrolment and 1026 owns its DEFAULT token.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    UNION ALL SELECT '1024_student_affiliation','subjects.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='subjects'
          AND column_name='is_active' AND column_default='false')
    -- (3) The coupling CHECKs are NULL-SAFE — tonight's lesson from
    --     profiles_institution_coupling_check. Section E sees the names; only the body shows
    --     whether the IS NOT NULL arm that stops UNKNOWN from passing is still there. Each
    --     pattern is the null guard of that specific CHECK, so a naive rewrite reads MISSING.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "study/listing coupling CHECKs keep their IS NOT NULL guards".
    --   all three constraints are dropped with the columns they coupled.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    UNION ALL SELECT '1024_student_affiliation','subject_i18n_lang_check = full names, no ISO codes',
      EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conname='subject_i18n_lang_check'
        AND pg_get_constraintdef(c.oid) LIKE '%''Turkish''%'
        AND pg_get_constraintdef(c.oid) LIKE '%''Persian''%'
        AND pg_get_constraintdef(c.oid) NOT LIKE '%''tr''%'
        AND pg_get_constraintdef(c.oid) NOT LIKE '%''en''%')
    -- (5) DERIVED policy counts. One read policy each; a second is almost certainly a write.
    UNION ALL SELECT '1024_student_affiliation','subjects + subject_i18n: exactly 1 policy each, SELECT to authenticated',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='subjects') = 1
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='subject_i18n') = 1
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public'
        AND tablename IN ('subjects','subject_i18n')
        AND (cmd <> 'SELECT' OR roles <> '{authenticated}'::name[]))
    -- (6) The institution coupling as 1024 rewrote it: 22's two arms plus
    --     "OR study_end_year IS NOT NULL", so a graduate keeps their institution. Exact text,
    --     so both a 22 re-run (arm gone) and a 20261001 re-run (guard gone) read MISSING.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "profiles_institution_coupling_check = 1024 form (graduate arm)".
    --   the constraint is dropped; the affiliation is not on profiles any more.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "check_profile_study_years rejects a future end year, trigger enabled on profiles".
    --   the trigger on profiles is dropped. The FUNCTION survives and the rule is still enforced — 1026 token "check_profile_study_years is bound to student_education" owns that now. One fact, one owner.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    -- ⚠ RETIRED 2026-10-08 by 20261095: "institutions: 25 rows, 24 active". The table now holds
    --   other countries; the TRNC half of that count is 1095's "24 XN rows" token, and each
    --   country's seed owns its own count. One fact, one owner.
    -- (2) Netkent stays deleted. 20261001's seed is ON CONFLICT (id) DO NOTHING, so
    --     re-running 1001 re-inserts it at sort_order 140 without a word. If this reads
    --     MISSING: supabase/recovery_institutions_netkent.sql (not 20261018 — it refuses).
    UNION ALL SELECT '1018_institutions_yodak_reconcile','institutions: Netkent (…000e) absent — a 20261001 re-run brings it back',
      NOT EXISTS(SELECT 1 FROM public.institutions WHERE id = '00000000-0000-4000-b000-00000000000e')
    -- (3) Kıbrıs İlim deactivated, NOT deleted — a profile references it and the FK is
    --     ON DELETE SET NULL — and Final carries YÖDAK's wording.
    UNION ALL SELECT '1018_institutions_yodak_reconcile','institutions: …0006 present and inactive, …0008 renamed',
      EXISTS(SELECT 1 FROM public.institutions
        WHERE id = '00000000-0000-4000-b000-000000000006' AND is_active = false)
      AND EXISTS(SELECT 1 FROM public.institutions
        WHERE id = '00000000-0000-4000-b000-000000000008' AND name = 'Uluslararası Final Üniversitesi')
    UNION ALL SELECT '1018_institutions_yodak_reconcile','institutions: the 8 added ids …000f–…0016 all present',
      (SELECT count(*) FROM public.institutions
        WHERE id BETWEEN '00000000-0000-4000-b000-00000000000f' AND '00000000-0000-4000-b000-000000000016') = 8
    -- The three held universities (1021), by id.
    UNION ALL SELECT '1021_institutions_held_three','institutions: the 3 added ids …0017–…0019 all present',
      (SELECT count(*) FROM public.institutions
        WHERE id BETWEEN '00000000-0000-4000-b000-000000000017' AND '00000000-0000-4000-b000-000000000019') = 3
    -- ASBÜ's confirmed city (1023). 1021's recorded INSERT is ON CONFLICT DO UPDATE with
    --     city NULL: the file's guard refuses a re-run, but the bare statement pasted alone
    --     puts NULL back, and a city-less row vanishes under every Student Hub region chip.
    UNION ALL SELECT '1023_institutions_asbu_city','institutions: ASBÜ (…0017) city is nicosia',
      EXISTS(SELECT 1 FROM public.institutions
        WHERE id = '00000000-0000-4000-b000-000000000017' AND city = 'nicosia')
    -- University links (1025). Counted, not listed: every ACTIVE university except Other
    --     carries an https link and nothing else does. A university added or reactivated
    --     without one, or a link pasted onto Kıbrıs İlim or Other, reads MISSING — add the
    --     link or change this count in the same commit, and say why.
    --     Scoped to the TRNC by 20261095: other countries' links are the seeds' (and may be
    --     NULL where a university's site could not be verified).
    UNION ALL SELECT '1025_institutions_website_urls','institutions: the 23 active TRNC universities carry an https link; …0006 and …00ff NULL',
      (SELECT count(*) FROM public.institutions WHERE website_url IS NOT NULL AND (to_jsonb(institutions) ->> 'country') = 'XN') = 23
      AND NOT EXISTS(SELECT 1 FROM public.institutions
        WHERE is_active AND website_url IS NULL AND (to_jsonb(institutions) ->> 'country') = 'XN')
      AND NOT EXISTS(SELECT 1 FROM public.institutions WHERE website_url !~ '^https://')
      AND NOT EXISTS(SELECT 1 FROM public.institutions
        WHERE id IN ('00000000-0000-4000-b000-000000000006', '00000000-0000-4000-b000-0000000000ff')
          AND website_url IS NOT NULL)
    -- (4) No short_name is a lowercase slug. 18's recorded INSERT is ON CONFLICT DO UPDATE,
    --     so pasting it again resets all eight to 'metuncc', 'itukktc', … — the file's guard
    --     refuses, the bare statement does not. Derived over the whole table: every real
    --     short name (DAÜ, ARUCAD, BAU, İTÜ-KKTC …) carries a capital.
    UNION ALL SELECT '1020_institutions_sort_prominence','institutions: no short_name is a lowercase slug',
      NOT EXISTS(SELECT 1 FROM public.institutions WHERE short_name ~ '^[a-z]+$')
    -- (5) Nothing buried. 19 put the eight rows at 150–220, under every existing university;
    --     20 moved them into the order. 150 is where the burying started, so any active row
    --     but Other at or past it means 19 was re-pasted or a new row was dropped at the bottom.
    --     Scoped to the TRNC by 20261095: other countries sort at 500, below every TRNC row.
    UNION ALL SELECT '1020_institutions_sort_prominence','institutions: no active TRNC row sorts at 150 or later',
      NOT EXISTS(SELECT 1 FROM public.institutions
        WHERE is_active AND (to_jsonb(institutions) ->> 'country') = 'XN' AND sort_order >= 150)
    -- ── 1008 ad_banners. FOUR tokens, because nothing that makes this system safe creates
    --    a named object sections A-G can see.
    --
    -- (1) The same is_active inversion, and a revert here is the sharpest of the three
    --     tables carrying it: an INSERT omitting the column would publish a PAID BANNER to
    --     every user's home screen the moment it was typed, before anyone decided the
    --     campaign should start.
    UNION ALL SELECT '1008_ad_banners','ad_banners.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='ad_banners'
          AND column_name='is_active' AND column_default = 'false')
    -- (2) starts_at and ends_at NOT NULL is what makes SCHEDULING REQUIRED. Drop either and
    --     an unbounded ad becomes expressible — a placement that never expires by itself,
    --     which is the one thing the flight window exists to guarantee. Dropping a NOT NULL
    --     creates and destroys no named object, so nothing else here can see it.
    --     COUNT-based, not name-based: it asserts BOTH ends, and if a third window column is
    --     ever added this goes red and that edit is the review moment.
    UNION ALL SELECT '1008_ad_banners','ad_banners flight window is NOT NULL both ends',
      (SELECT count(*) = 2 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='ad_banners'
          AND column_name IN ('starts_at','ends_at') AND is_nullable = 'NO')
    -- (3) bump_ad_counter is SECURITY DEFINER, and a SECURITY DEFINER function WITHOUT a
    --     pinned search_path is a privilege-escalation hole: a caller able to create objects
    --     in an earlier schema can shadow `ad_banners` and have the body run against their
    --     own table as the owner. A later CREATE OR REPLACE that omits the SET clause leaves
    --     the function present, working and unsafe — section C sees the NAME and cannot see
    --     this. Derived from pg_proc, never from the migration file.
    UNION ALL SELECT '1008_ad_banners','bump_ad_counter is SECURITY DEFINER with pinned search_path',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='bump_ad_counter'
          AND p.prosecdef
          AND p.proconfig IS NOT NULL
          AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%'))
    -- (4) The public SELECT policy must carry the FLIGHT WINDOW, not merely is_active.
    --     QUERY 3 counts policies and cannot see what one SAYS. Without the window an
    --     expired campaign stays READABLE — and it looks perfect on screen for exactly as
    --     long as the campaign is current, so the failure surfaces on the day somebody stops
    --     paying, which is the worst possible day to discover it.
    --
    --     POSITIVE anchors only, on the three column names. This reads pg_policies.qual,
    --     which renders the expression WITHOUT comments — but the 0827/0924 tokens record
    --     what a negative over a definition costs, and there is nothing here a positive
    --     cannot express.
    UNION ALL SELECT '1008_ad_banners','ad_banners public SELECT enforces the flight window',
      EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='ad_banners'
          AND policyname='ad_banners_select_public'
          AND qual LIKE '%is_active%' AND qual LIKE '%starts_at%' AND qual LIKE '%ends_at%')
    -- ── 1009 position x module. THREE tokens, none of which any other section can see.
    --
    -- (1) THE OLD `slot` COLUMN IS GONE. A half-applied restructure — new columns added,
    --     old column not dropped — leaves TWO schemes live at once, which is the exact
    --     state this migration existed to end. Section B confirms the new columns EXIST;
    --     only this can confirm the old one does not.
    UNION ALL SELECT '1009_ad_position_module','ad_banners.slot is dropped',
      NOT EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='ad_banners' AND column_name='slot')
    -- (2) THE ad_modules SEED IS EXACTLY FOUR, AND newcomerEssentials IS NOT ONE OF THEM.
    --     A COUNT, not a name list — if a fifth module is genuinely added this goes red and
    --     that edit is the review moment. The second half is the one that matters: the
    --     Welcome Guide has NO LIST, so a lookup row for it would accept a PAID campaign
    --     that renders nowhere and passes every other check in this repo. Inert inventory
    --     that looks sold is worse than absent inventory.
    UNION ALL SELECT '1009_ad_position_module','ad_modules seeded 4, newcomerEssentials absent',
      ((SELECT count(*) FROM public.ad_modules) = 4
       AND NOT EXISTS(SELECT 1 FROM public.ad_modules WHERE module = 'newcomerEssentials'))
    -- (3) THE FK IS ON DELETE RESTRICT. CASCADE here would mean deleting a module row
    --     silently deletes every ad sold against it — a paid campaign disappearing with no
    --     error anywhere. confdeltype 'r' = RESTRICT; 'c' would be CASCADE. Read from
    --     pg_constraint, not from the migration file that claims to have set it.
    UNION ALL SELECT '1009_ad_position_module','ad_banners_module_fkey is ON DELETE RESTRICT',
      EXISTS(SELECT 1 FROM pg_constraint
        WHERE conname='ad_banners_module_fkey' AND contype='f' AND confdeltype='r')
    -- search_content gained a towing_companies arm. CREATE OR REPLACE adds no new named
    -- object, so only a body token can tell the new definition from the old one.
    -- Unclaimed pharmacies leave the search index (0924). CREATE OR REPLACE adds no named
    -- object, so section C sees the NAME and cannot see the CHANGE — and the failure is the
    -- silent kind: search_content keeps existing, keeps running, keeps returning rows, and
    -- quietly starts returning all 387 unclaimed pharmacies again while the client still
    -- hides them from every list. That asymmetry is the whole thing this slice removed.
    --
    -- POSITIVE ILIKE, deliberately. `provider_id` appeared ZERO times in the pre-0924 body,
    -- so its presence is a clean signal that the new definition is deployed. A NOT ILIKE
    -- companion is NOT added here on purpose: pg_get_functiondef() returns the comments too
    -- (see the 0827 token), and the predicate's own explanatory comment names the words a
    -- negative clause would forbid. Assert what must BE there, not what must be absent.
    UNION ALL SELECT '0924_search_content_hide_unclaimed_pharmacies','search_content excludes unclaimed pharmacies',
      (SELECT pg_get_functiondef('public.search_content(text,double precision,double precision)'::regprocedure)
         ILIKE '%provider_id%')
    UNION ALL SELECT '0906_search_content_add_towing','search_content covers towing_companies',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='search_content'
          AND pg_get_functiondef(p.oid) ILIKE '%towing_companies%')
    UNION ALL SELECT '0904_accommodation_partner_feed','properties_touch_updated_at is conditional',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='properties_touch_updated_at'
          AND pg_get_functiondef(p.oid) ILIKE '%last_seen_at%'
          AND pg_get_functiondef(p.oid) ILIKE '%view_count%')
    -- ── 0910 contact_events. FIVE tokens, because almost nothing that makes this
    -- table safe is a named object: a view, a view OPTION, two absences and a
    -- column-level grant. Sections A-I are blind to every one of them.
    --
    -- The reporting view. No section of this register covers views at all, so without
    -- this token a DB that never got the migration reads as fully OK while the only
    -- deduped, spam-resistant number in the system does not exist.
    UNION ALL SELECT '0910_contact_events','contact_events_monthly view exists',
      to_regclass('public.contact_events_monthly') IS NOT NULL
    -- security_invoker=true is the ONLY thing stopping the view from leaking the whole
    -- contact log to every signed-in customer: a view runs as its OWNER unless the
    -- option is set, this one is owned by postgres, and postgres bypasses RLS. It is a
    -- reloption, not an object — a CREATE OR REPLACE VIEW that drops it is invisible to
    -- every other check here and produces no error at any point.
    UNION ALL SELECT '0910_contact_events','contact_events_monthly is security_invoker',
      COALESCE((SELECT reloptions FROM pg_class WHERE oid = to_regclass('public.contact_events_monthly'))
               @> ARRAY['security_invoker=true'], false)
    -- THE ANONYMITY CONTRACT, as an absence. No user_id / device id / session id / IP /
    -- dedup key, ever — see the migration header on why a recurring key, not `region`,
    -- is what would turn this counter into a log of individuals. An absence cannot be
    -- expressed by any existence section, and adding such a column raises no error.
    UNION ALL SELECT '0910_contact_events','contact_events carries NO identifier column',
      to_regclass('public.contact_events') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='contact_events'
          AND column_name IN ('user_id','device_id','session_id','install_id','ip','ip_address','dedup_key'))
    -- created_at is unforgeable ONLY because it is not in the column-level INSERT grant
    -- — there is no trigger behind it. A stray `GRANT ALL ON contact_events TO anon`
    -- (or a re-run of Supabase's default privileges) silently restores the ability to
    -- backdate a tap into last month's invoice period. Also asserts anon has no read.
    -- ⚠ The privilege calls take the table's OID from a subquery on to_regclass, NOT a
    -- literal table name. has_column_privilege('anon','public.contact_events',...) RAISES
    -- when the table is absent, and PostgreSQL does not promise AND evaluates left to
    -- right — so a name-literal guard would turn this whole drift report into a hard
    -- error on every DB that has not applied 0910 yet. No match here yields NULL, which
    -- COALESCE turns into a normal STALE/MISSING row. Same class of trap as the
    -- to_regclass-not-::regclass note in the 0902 tokens above.
    UNION ALL SELECT '0910_contact_events','contact_events grants: created_at unwritable, anon unreadable',
      COALESCE((SELECT has_column_privilege('anon', c.oid, 'module', 'INSERT')
                   AND NOT has_column_privilege('anon', c.oid, 'created_at', 'INSERT')
                   AND NOT has_column_privilege('authenticated', c.oid, 'created_at', 'INSERT')
                   AND NOT has_table_privilege('anon', c.oid, 'SELECT')
                FROM pg_class c WHERE c.oid = to_regclass('public.contact_events')), false)
    -- No FK on entity_id, deliberately: the key is polymorphic (towing_companies.id
    -- today, facilities.id / home_services.id later). An FK added later points at one
    -- table and starts silently rejecting every other module's taps.
    UNION ALL SELECT '0910_contact_events','contact_events.entity_id has NO foreign key',
      to_regclass('public.contact_events') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events') AND contype='f')
    -- ── 20261014 contact_events action = 'website'. A DROP-then-ADD of the SAME
    -- constraint NAME, so the E-section token for contact_events_action_check stays
    -- green whether or not the migration was applied — it asserts a name exists, and
    -- the name never went away. That is precisely the `facilities.area` failure this
    -- register exists to catch, so the DEFINITION is asserted here instead.
    --
    -- The dorm showcase's website CTA logs action='website'. logContactEvent is
    -- fire-and-forget and cannot throw, so an unapplied migration does not error — the
    -- INSERT is rejected and swallowed, and website taps read as a permanent zero that
    -- is indistinguishable from nobody tapping. Apply BEFORE flipping DORMS_LIVE.
    --
    -- Asserts the ADDITION and the SURVIVAL of the original three separately: a file
    -- that replaced the vocabulary rather than extending it would pass a check that
    -- only looked for 'website'.
    UNION ALL SELECT '20261014_website_action','contact_events action CHECK permits website',
      COALESCE(position('website' in (SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events')
          AND conname  = 'contact_events_action_check')) > 0, false)
    UNION ALL SELECT '20261014_website_action','contact_events action CHECK kept call/whatsapp/call_secondary',
      COALESCE((SELECT position('''call''' in d) > 0
                   AND position('''whatsapp''' in d) > 0
                   AND position('''call_secondary''' in d) > 0
                FROM (SELECT pg_get_constraintdef(oid) d FROM pg_constraint
                       WHERE conrelid = to_regclass('public.contact_events')
                         AND conname  = 'contact_events_action_check') x), false)
    -- ── 20261046 contact_events action = 'maps'. Same DROP-then-ADD of the same name as
    -- 20261014, so the same blind spot: the E-section name token cannot see it. The pet
    -- hotel directions button logs action='maps'; unapplied, every tap is rejected and
    -- swallowed and directions demand reads as zero. Apply BEFORE flipping PET_HOTEL_LIVE.
    -- Literals are matched WITH quotes, so a dropped bare 'call' cannot hide inside
    -- 'call_secondary'. Addition and survival are separate tokens, as for 20261014.
    UNION ALL SELECT '20261046_maps_action','contact_events action CHECK permits maps',
      COALESCE(position('''maps''' in (SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events')
          AND conname  = 'contact_events_action_check')) > 0, false)
    UNION ALL SELECT '20261046_maps_action','contact_events action CHECK kept call/whatsapp/call_secondary/website',
      COALESCE((SELECT position('''call''' in d) > 0
                   AND position('''whatsapp''' in d) > 0
                   AND position('''call_secondary''' in d) > 0
                   AND position('''website''' in d) > 0
                FROM (SELECT pg_get_constraintdef(oid) d FROM pg_constraint
                       WHERE conrelid = to_regclass('public.contact_events')
                         AND conname  = 'contact_events_action_check') x), false)
    -- ── 0910 contact_events MODULE vocabulary. THE SAME BLIND SPOT THE TWO TOKENS
    -- ABOVE CLOSE FOR `action`, left open for `module` until 2026-09-14.
    --
    -- The E-section token at ('0910_contact_events','contact_events_module_check')
    -- asserts a constraint of that NAME exists. It says nothing about what the name
    -- permits — and the module vocabulary is extended by DROP-then-ADD of the same
    -- name, exactly like the action one, so that token stays green through any
    -- redefinition. Found while wiring the Shiny Paw pet hotel surface, which logs
    -- contact taps as module='pets': the repo could prove the migration FILE said
    -- 'pets', and could not prove the DATABASE did.
    --
    -- Why it matters in the same way 'website' did: logContactEvent is
    -- fire-and-forget and cannot throw, so a module the CHECK rejects does not error.
    -- The INSERT is refused and swallowed, and every contact tap for that module reads
    -- as a permanent zero — indistinguishable from nobody tapping.
    --
    -- Verified against the live database 2026-09-14 (pg_get_constraintdef, not the
    -- migration file): twelve values, 'pets' among them.
    --
    -- A COUNT, not a remembered name list. A token phrased as "and these eleven others
    -- are still there" goes quiet about whatever it forgot to name; a count has a red
    -- to go to. If a legitimate new module takes this to 13, bump it HERE in the same
    -- commit that adds it and say why — that edit is the review moment a name list
    -- never creates.
    UNION ALL SELECT '0910_contact_events','contact_events module CHECK permits pets',
      COALESCE(position('''pets''' in (SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events')
          AND conname  = 'contact_events_module_check')) > 0, false)
    -- ⚠ RETIRED 2026-09-29 by 20261059: "contact_events module CHECK carries exactly 12 modules".
    --   20261059 adds 'hotels', making 13. Retired rather than bumped (one count, one owner):
    --   the 1059 token "contact_events module vocabulary is exactly the 13-module set" owns the
    --   module vocabulary now, as an exact SET — a count passes with a module swapped out. The
    --   'pets' token above is 0910's own fact and stays.
    -- ── 0925 moderation normalization. Behaviour-only CREATE OR REPLACE on
    -- contains_blocked_term(), so section C sees the NAME and cannot see the CHANGE.
    -- Without these tokens a database still on the old body reads 100% OK while the
    -- word filter is walked around by typing in Turkish capitals — measured live on
    -- 2026-08-29: contains_blocked_term('SİKİK') returned false.
    --
    -- (1) The matcher calls the normalizer at all. If this is false, the whole slice
    -- never ran, and — worse than not running — utils/moderationNormalize.js on the
    -- client DID ship, so the inline preview now blocks text the server accepts and
    -- accepts text the server blocks. Divergence, in both directions at once.
    -- Either function may hold the call: 0925 put it in contains_blocked_term, and 0926
    -- moved the lookup into blocked_term_hit and left a thin wrapper behind. Naming only
    -- the first would report STALE forever the moment 0926 applied — a drift checker
    -- carrying a known-false positive teaches the reader to skim, and the next real
    -- MISSING gets skimmed with it.
    UNION ALL SELECT '0925_moderation_normalization','the matcher normalizes before matching',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname IN ('contains_blocked_term','blocked_term_hit')
          AND pg_get_functiondef(p.oid) ILIKE '%normalize_for_moderation%')
    -- (2) The normalizer's body is the FULL one. A partial paste, or an older draft,
    -- can define the function and cover only some of the class — which is invisible to
    -- (1) and to section C alike. Assert the three characters that each stand for one
    -- of the three separate defects, and the NFC that keeps accents intact.
    -- Asserted through pg_get_functiondef, not by reading the migration file: a
    -- migration is a statement of intent, and between it and the database sit a manual
    -- paste and a later CREATE OR REPLACE.
    UNION ALL SELECT '0925_moderation_normalization','normalize_for_moderation covers İ + zero-width + tatweel',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='normalize_for_moderation'
          AND pg_get_functiondef(p.oid) LIKE '%0130%'        -- Turkish capital İ
          AND pg_get_functiondef(p.oid) LIKE '%200B%'        -- zero-width range
          AND pg_get_functiondef(p.oid) LIKE '%0640%'        -- Arabic tatweel
          AND pg_get_functiondef(p.oid) ILIKE '%NFC%')       -- NOT NFD/NFKD: no accent folding
    -- (3) Still not an RPC. Every public function is exposed by PostgREST unless EXECUTE
    -- is revoked, and the standing constraint on this work is that no new RPC appears.
    -- A later GRANT, or a restore that reinstated the default PUBLIC execute, is
    -- otherwise undetectable — the function keeps working either way.
    -- aclexplode, NOT has_function_privilege(): the latter RAISES on a function that does
    -- not exist, and absence is precisely the state this token has to be able to REPORT.
    -- A never-applied migration would otherwise turn the whole drift check into a hard
    -- error — the same trap the to_regclass note above records.
    -- proacl IS NOT NULL is load-bearing: a NULL ACL means DEFAULT privileges, and the
    -- default for a function is EXECUTE to PUBLIC. Here, no ACL is the FAILING state.
    UNION ALL SELECT '0925_moderation_normalization','normalize_for_moderation is NOT callable by anon/authenticated',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='normalize_for_moderation'
          AND p.proacl IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM aclexplode(p.proacl) a
                         LEFT JOIN pg_roles r ON r.oid = a.grantee
                         WHERE a.privilege_type='EXECUTE'
                           AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated'))))
    -- (4) The one assertion here about CONTENT rather than shape. Every term must still
    -- match itself; normalization that quietly broke `piç` or `şerefsiz` would leave
    -- tokens 1-3 green and the filter half dead. DERIVED — it counts the rows that fail,
    -- so it cannot go green by forgetting one, and it keeps working as Phase C grows the
    -- table from 54 rows to ~510.
    UNION ALL SELECT '0925_moderation_normalization','every blocked_terms row still matches itself',
      NOT EXISTS(SELECT 1 FROM public.blocked_terms WHERE NOT public.contains_blocked_term(term))
    -- ── 0926 rejection log. contains_blocked_term was REDEFINED again (into a wrapper),
    -- so 0925's token above stays true while saying nothing about this slice.
    --
    -- (1) The wrapper is installed. If false, the six triggers still work but nothing is
    -- ever logged — and the AdminScreen Moderation tab reads an empty table and reports
    -- "no false positives", which is the most confident wrong answer available.
    UNION ALL SELECT '0926_moderation_rejection_log','contains_blocked_term delegates to blocked_term_hit',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='contains_blocked_term'
          AND pg_get_functiondef(p.oid) ILIKE '%blocked_term_hit%')
    -- (2) The breadcrumb. This is the ONLY record of a rejection from a client that does
    -- not self-report, and it is one line in a function body — trivially lost to a later
    -- CREATE OR REPLACE by someone who did not know it was load-bearing.
    UNION ALL SELECT '0926_moderation_rejection_log','blocked_term_hit still writes the RAISE LOG breadcrumb',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='blocked_term_hit'
          AND pg_get_functiondef(p.oid) ILIKE '%RAISE LOG%')
    -- (3) All four trigger functions still route through contains_blocked_term. The claim
    -- "one change reaches all six surfaces" is only true while this holds; if someone
    -- inlines the matcher into one of them, that surface silently stops logging while
    -- every other token here stays green. DERIVED count of the four, not a spot check.
    UNION ALL SELECT '0926_moderation_rejection_log','all 4 content-filter trigger functions still route through the matcher',
      (SELECT count(*) = 4 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public'
          AND p.proname IN ('check_ugc_on_insert','check_facility_content',
                            'check_change_request_content','check_place_content')
          AND pg_get_functiondef(p.oid) ILIKE '%contains_blocked_term%')
    -- (4) EXACTLY two policies. Counted, not named. A third would most likely be an author
    -- SELECT added in sympathy for a confused user — which hands back the oracle this
    -- design spends its whole budget denying. If a third is ever legitimate, bump the
    -- number here in the same commit and say why; that edit is the review moment.
    UNION ALL SELECT '0926_moderation_rejection_log','moderation_rejections has EXACTLY 2 policies (no author SELECT)',
      (SELECT count(*) = 2 FROM pg_policies
        WHERE schemaname='public' AND tablename='moderation_rejections')
    -- ── 0927 Tier 1. The applied-side half of check-terms-commitment.mjs, which can only
    -- see COMMITTED migrations. Both terms copies promise removal within 24 hours; before
    -- 0927 every admin UPDATE on these three tables was denied by RLS and supabase-js
    -- reported success anyway. Reproduced in production 2026-08-30: report actioned,
    -- hidden_at NULL, review still served to a signed-out visitor.
    --
    -- ⚠ THE COUNT TOKEN THAT USED TO LIVE HERE IS RETIRED (2026-08-30), not bumped.
    -- It asserted 6 policies per table. 0928 then added the owner soft-delete policy and
    -- moved reviews and questions to 7, so it went STALE/MISSING against a database that
    -- is exactly right — and 0928's own token, "policy counts are 7 / 7 / 6", was GREEN
    -- two rows below it, asserting the same fact against the current number.
    --
    -- Bumping 6 to 7 here was the wrong fix: TWO tokens counting the same set is how the
    -- stale one arose, and the second would drift again at the next policy change. One
    -- count, one owner. 0928's token owns it; this migration keeps the half that is
    -- genuinely its own — that the UPDATE policy is PERMISSIVE — which no count can see.
    --
    -- The rule this cost us: when a migration CHANGES a count another migration's token
    -- asserts, retire or move that token IN THE SAME COMMIT. A drift report carrying a
    -- known-stale row teaches the reader to skim, and the next real MISSING gets skimmed
    -- with it — which this file already warns about twice, for the same reason.
    --
    -- The sixth policy is PERMISSIVE. A restrictive UPDATE policy grants nothing, so the
    -- count above would be satisfied by a policy that leaves admin Remove exactly as
    -- broken as it was — the count and the kind have to be asserted separately.
    UNION ALL SELECT '0927_admin_ugc_update_policies','all 3 have a PERMISSIVE UPDATE policy (a RESTRICTIVE one grants nothing)',
      (SELECT count(DISTINCT tablename) = 3 FROM pg_policies
        WHERE schemaname='public' AND tablename IN ('reviews','questions','answers')
          AND cmd='UPDATE' AND permissive='PERMISSIVE')
    -- ── 0928/0929/0930 soft delete + answer gates.
    -- (1) Counts move 6/6/6 -> 7/7/6. answers only has its SELECT policy REPLACED, so it
    -- must STAY at 6: a 7 there means the DROP missed and two SELECT policies now OR
    -- together — the more permissive wins and hidden answers become readable again.
    UNION ALL SELECT '0928_ugc_soft_delete','policy counts are 7 / 7 / 6 on reviews / questions / answers',
      (SELECT count(*) = 7 FROM pg_policies WHERE schemaname='public' AND tablename='reviews')
      AND (SELECT count(*) = 7 FROM pg_policies WHERE schemaname='public' AND tablename='questions')
      AND (SELECT count(*) = 6 FROM pg_policies WHERE schemaname='public' AND tablename='answers')
    -- (2) The guard must still IGNORE the moderation columns. "Tighten" it to reject every
    -- non-deleted_at change and auto_hide_reported_content's UPDATE starts raising — and
    -- because that trigger is AFTER INSERT on content_reports, the failure lands on the
    -- REPORT. Every third report would be lost, and the symptom points nowhere near here.
    UNION ALL SELECT '0928_ugc_soft_delete','guard_owner_soft_delete still ignores hidden_at (auto-hide would break)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='guard_owner_soft_delete'
          AND pg_get_functiondef(p.oid) ILIKE '%hidden_at%'
          AND pg_get_functiondef(p.oid) ILIKE '%hidden_reason%')
    -- (3) Both read policies gained the gate. These were drop-and-recreate of names that
    -- already existed, so policy EXISTENCE says nothing about the change.
    UNION ALL SELECT '0928_ugc_soft_delete','public read reviews + read questions both filter deleted_at',
      (SELECT count(*) = 2 FROM pg_policies
        WHERE schemaname='public' AND cmd='SELECT' AND qual ILIKE '%deleted_at%'
          AND ((tablename='reviews' AND policyname='public read reviews')
            OR (tablename='questions' AND policyname='read questions')))
    -- (4) ABSENCE of the old constraint AND the index being PARTIAL. A plain unique index
    -- passes existence while permanently barring anyone who deletes a review from ever
    -- reviewing that facility again.
    UNION ALL SELECT '0928_ugc_soft_delete','reviews_customer_facility_unique is GONE, replaced by a PARTIAL index',
      NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='reviews_customer_facility_unique')
      AND EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public'
                  AND indexname='reviews_customer_facility_live_uniq'
                  AND indexdef ILIKE '%deleted_at IS NULL%')
    -- (5) ⚠ THE 0929 TOKEN THAT LIVED HERE IS RETIRED (2026-08-31), NOT BUMPED.
    -- It asserted that reviews_appointment_live_uniq EXISTS. 20261003 DROPS that index,
    -- because its column (reviews.appointment_id) is removed by 20261004 — so the token
    -- would have gone STALE/MISSING against a database that is exactly right, which is
    -- the failure this file already warns about twice. There is nothing to bump it TO:
    -- the object it names is gone on purpose. One fact, one owner; the fact is now
    -- "the appointment coupling is gone", owned by the 1003 tokens below.
    --
    -- ── 20261003 reviews decoupled from appointments. THREE tokens, and the first is
    -- the most important assertion in this file: it is an ABSENCE that protects DATA.
    --
    -- (a) THE CASCADE IS GONE. reviews.appointment_id's FK was ON DELETE CASCADE, so
    -- while it existed ANY delete of an appointment row silently deleted the review
    -- attached to it. If this reads STALE/MISSING while the appointments table still
    -- exists, 20261003 was never applied and 20261004 MUST NOT BE RUN.
    UNION ALL SELECT '1003_reviews_decouple','reviews_appointment_id_fkey is GONE (the CASCADE that would eat reviews)',
      NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='reviews_appointment_id_fkey')
    -- (b) The INSERT policy gates on facility liveness. This is the ONE thing the
    -- decoupling ADDS rather than removes, and a policy body is invisible to Q3's
    -- count: without it, reviews accumulate on draft rows (the Girne duplicate
    -- 91338177, parked deliberately), suspended rows, and moderation-hidden rows —
    -- unreachable and unmoderatable, but still counted the moment one is published.
    UNION ALL SELECT '1003_reviews_decouple','review INSERT requires an ACTIVE, unhidden facility',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='reviews'
              AND policyname='customers insert own reviews'
              AND with_check ILIKE '%active%' AND with_check ILIKE '%hidden_at%')
    -- (c) The blocked-term filter still scans the right column. check_ugc_on_insert takes
    -- its column from TG_ARGV[0]; a trigger recreated without 'comment' would scan
    -- NOTHING and pass every blocked term while existing under the right name, which
    -- section D cannot see. tgenabled='O' because a DISABLED trigger also exists.
    -- ⚠ pg_get_triggerdef, NOT tgargs. tgargs is BYTEA with null-terminated arguments,
    -- so tgargs::text renders \x636f6d6d656e7400 and can never contain the substring
    -- 'comment'. The first version of this token used position() on it and would have
    -- read STALE/MISSING forever against a perfectly correct trigger — a check phrased
    -- in a different encoding from the value it reads. LIKE, not ILIKE: 'Comment' is a
    -- different TG_ARGV value. Anchored on the whole call so a column named `comment`
    -- in a future WHEN clause cannot satisfy it.
    UNION ALL SELECT '1003_reviews_decouple','check_review_content still scans ''comment'' and is ENABLED',
      EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid='public.reviews'::regclass
              AND t.tgname='check_review_content' AND NOT t.tgisinternal
              AND t.tgenabled='O'
              AND pg_get_triggerdef(t.oid) LIKE '%check_ugc_on_insert(''comment'')%')
    -- ── 20261004 appointments removed. SIX tokens. Four until 2026-09-02, when the
    -- single three-function body token was split into one per function so that a red
    -- NAMES the function it is about. Two are pure ABSENCES, which no existence section
    -- can express; three pair an absence with a positive; the last guards a function
    -- that survived.
    UNION ALL SELECT '1004_appointments_removal','public.appointments is GONE',
      to_regclass('public.appointments') IS NULL
    -- DERIVED count, not six name checks: a count cannot go green by forgetting one.
    -- get_customer_contacts is here for a reason — its predicate required an appointment,
    -- so leaving it would mean a function returning zero rows to every caller forever,
    -- which this repo has twice mistaken for a working one.
    UNION ALL SELECT '1004_appointments_removal','all 6 booking-only functions dropped (derived count)',
      (SELECT count(*) = 0 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname IN
          ('get_customer_contacts','process_garage_pending','process_grooming_pending',
           'record_no_show','check_pending_appointment_limit','appointments_guard_requested_time'))
    -- The three EDITED functions no longer touch appointments. They were edited, not
    -- dropped — delete_own_account is the account-deletion path and a store commitment —
    -- so section C still sees all three NAMES and cannot see whether the edit happened.
    -- A body still saying FROM appointments raises at runtime, mid account-deletion.
    --
    -- ⚠ REWRITTEN 2026-09-02, AND THE FUNCTIONS WERE NEVER WRONG. The first version was
    -- ONE token asserting NOT ILIKE '%appointments%' over a count(*) = 3, and it read
    -- STALE/MISSING against three bodies that are exactly right. pg_get_functiondef()
    -- returns the PROSE — the same trap the 0827 token above documents — and all three
    -- replacements explain in a comment which appointment branch they lost:
    -- insert_notification says "keyed on appointments", the other two say
    -- "removed 20261004". The bare word is therefore present in every CORRECT body, and
    -- the only way to satisfy that token was to delete the comments that tell the next
    -- reader why the branches went and not to re-add one. The comment is the valuable
    -- half. IF ONE OF THESE GOES RED, READ THE BODY BEFORE ASSUMING A REGRESSION.
    --
    -- Three changes, each with a reason:
    -- (1) THE NEGATIVE IS CODE-SHAPED: 'FROM appointments' — the anchor 20261004's own
    --     pre-guards and its section 9(e) used. It matches `DELETE FROM appointments`
    --     and `FROM appointments a`, and it matches none of the three live comments.
    --     Verified 2026-09-02 against pasted pg_get_functiondef output, NOT against the
    --     migration file. The residual cost is real and is the price of any text check:
    --     prose in these three bodies must never contain that exact phrase.
    -- (2) ONE TOKEN PER FUNCTION. count(*) = 3 went red as a single anonymous row for
    --     any of the three, so the report named a slice instead of a function.
    -- (3) A POSITIVE BESIDE EACH NEGATIVE, because an absence passes on a function that
    --     is empty, truncated or half-replaced — the 0827 trio logic. Be honest about
    --     what each positive does: delete_own_account and insert_notification are the
    --     OLD body MINUS lines, so no marker tells new from old there and the negative
    --     carries the whole claim; those positives are emptiness guards only.
    --     notify_facility_owner is the exception — its narrowed enum literal cannot
    --     occur in the old, longer one, so there the positive discriminates too.
    -- COUNT THE NAME, MATCH THE BODY — two separate clauses, and the split is not
    -- pedantry. `count(*) = 1` with the markers inside the WHERE counts only the
    -- functions that MATCH, so a resurrected overload still querying appointments is
    -- excluded by the very negative meant to catch it and the count reads 1: green,
    -- beside a live function pointing at a dropped table. Exactly the EXISTS blindness
    -- the split was supposed to remove. So: count every function of that NAME, and
    -- require bool_and over their bodies. Two overloads go red whichever one matches.
    -- coalesce(..., false) because bool_and over zero rows is NULL, and a NULL assertion
    -- does not fire — the 20261001 lesson. One signature each, confirmed 2026-09-02.
    -- Dry-run before commit, and the surfaces are NOT the same one: the three predicates
    -- are TRUE against the 20261004 bodies as applied — each marker independently
    -- confirmed in pasted live pg_get_functiondef output, 2026-09-02 — and FALSE against
    -- the pre-1004 bodies in git (20260718 / 20260726 / 20260923).
    UNION ALL SELECT '1004_appointments_removal','delete_own_account no longer queries appointments (and still ends at auth.users)',
      (SELECT count(*) = 1 AND coalesce(bool_and(
                  pg_get_functiondef(p.oid) ILIKE '%DELETE FROM auth.users%'
              AND pg_get_functiondef(p.oid) NOT ILIKE '%FROM appointments%'), false)
         FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='delete_own_account')
    UNION ALL SELECT '1004_appointments_removal','insert_notification no longer queries appointments (still inserts, still denies)',
      (SELECT count(*) = 1 AND coalesce(bool_and(
                  pg_get_functiondef(p.oid) ILIKE '%INSERT INTO notifications%'
              AND pg_get_functiondef(p.oid) ILIKE '%RAISE EXCEPTION%'
              AND pg_get_functiondef(p.oid) NOT ILIKE '%FROM appointments%'), false)
         FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='insert_notification')
    UNION ALL SELECT '1004_appointments_removal','notify_facility_owner takes only ''question'' and no longer queries appointments',
      (SELECT count(*) = 1 AND coalesce(bool_and(
                  pg_get_functiondef(p.oid) ILIKE '%p_kind NOT IN (''question'')%'
              AND pg_get_functiondef(p.oid) NOT ILIKE '%FROM appointments%'), false)
         FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_facility_owner')
    -- is_customer_blocked SURVIVES but is now PERMANENTLY FALSE: record_no_show was its
    -- only writer, so profiles.blocked_until can never be set again. Kept only because
    -- the questions INSERT policy references it and would break without it. Registered
    -- so the next reader does not mistake a dead guard for a live one — a guard that
    -- cannot fire is exactly the decoration this file warns about elsewhere. A future
    -- slice should give it a writer or remove it deliberately, not find it by accident.
    -- Both halves asserted: the function is here, and its writer is not.
    UNION ALL SELECT '1004_appointments_removal','is_customer_blocked kept (DEAD guard — no writer since 20261004)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='is_customer_blocked')
      AND (SELECT count(*) = 0 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='public' AND p.proname='record_no_show')
    -- (6) BOTH gates on answers. One without the other is the more dangerous half-fix:
    -- gating the answer but not the parent leaves a removed thread's replies readable.
    UNION ALL SELECT '0930_answers_read_gates','read answers gates on its own hidden_at AND the parent question',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='answers'
              AND policyname='read answers'
              AND qual ILIKE '%hidden_at%' AND qual ILIKE '%deleted_at%')
    -- ══ Profile completion gate (Slice 1) ═══════════════════════════════════
    -- EIGHT tokens (the eighth arrived with 20261006 and is at the end of this block).
    -- Almost nothing that makes this slice SAFE is a named object: a trigger body, an
    -- index's target column, three absences, two derived counts and one value set.
    -- Sections A-I see the names and cannot see any of it.
    --
    -- (1) The profiles filter routes through the SHARED matcher, so it inherits
    -- 20260925's normalization and 20260926's RAISE LOG breadcrumb and hit_count. If
    -- someone inlines a matcher here instead, this surface silently stops logging while
    -- section D still reports a trigger of the right name.
    UNION ALL SELECT '1001_profile_completion','profiles content filter routes through contains_blocked_term',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) ILIKE '%contains_blocked_term%')
    -- (2) Uniqueness is on the NORMALIZED form. A raw-string unique index satisfies
    -- section F's existence check identically and is defeated by the shift key or one
    -- zero-width character — the exact evasion class 20260925 closed. Both halves are
    -- asserted: the index target, and the trigger that fills it.
    UNION ALL SELECT '1001_profile_completion','display_name uniqueness is on the NORMALIZED column, not the raw string',
      EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public'
              AND indexname='profiles_display_name_norm_uniq'
              AND indexdef ILIKE '%UNIQUE%'
              AND indexdef ILIKE '%display_name_normalized%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) ILIKE '%normalize_display_name%')
    -- (3) The IS-DISTINCT-FROM guards survived. "Tightening" this trigger to check on
    -- EVERY update locks any user whose STORED full_name contains a blocked term out of
    -- their own row — including App.js's push_token write, which fails into a bare
    -- .then(). It would present as "this user stopped getting notifications" and point
    -- nowhere near here. The migration's DO block plants exactly that row and proves it.
    UNION ALL SELECT '1001_profile_completion','profile filter fires only on CHANGE (push_token writes stay possible)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) ILIKE '%NEW.full_name IS DISTINCT FROM OLD.full_name%'
          AND pg_get_functiondef(p.oid) ILIKE '%NEW.display_name IS DISTINCT FROM OLD.display_name%')
    -- (4) The 13-year rule is in the TRIGGER. It cannot be a CHECK — CURRENT_DATE is
    -- STABLE and a CHECK requires IMMUTABLE — so sections B and E are structurally
    -- blind to whether it exists at all. This token is the only thing that can see it.
    -- Mirrors MIN_SIGNUP_AGE in constants/profileGate.js; npm run profile:check reads
    -- both and fails on disagreement.
    -- ─── 1016 CONSENT STAMPING, AND WHY A COLUMN CHECK CANNOT SEE IT ──────────
    --
    -- Section B proves the four columns exist. It cannot see WHO IS ALLOWED TO WRITE
    -- them, and that is the whole design: terms_accepted_at and marketing_opt_in_at are
    -- stamped by check_profile_name_content branches (g) and (h), so a client-supplied
    -- timestamp is overwritten rather than honoured. CREATE OR REPLACE creates no named
    -- object, so only a body token can tell the stamping version from the one before it.
    --
    -- If this goes red the columns are still there and writes still succeed — they just
    -- start recording whatever the DEVICE said the time was. Silent, and it is the exact
    -- value an acceptance record exists to be trusted on.
    --
    -- Anchored on the assignment SHAPE, never on a bare word: pg_get_functiondef returns
    -- the COMMENTS, and the branches' own prose mentions both column names repeatedly.
    UNION ALL SELECT '1016_profile_consent','consent timestamps are server-stamped in the trigger, not client-supplied',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) LIKE '%NEW.terms_accepted_at := now()%'
          AND pg_get_functiondef(p.oid) LIKE '%NEW.marketing_opt_in_at := now()%'
          -- The pass-through arms are what stop an unrelated UPDATE re-dating a consent
          -- given months ago. Without them the token above would pass on a trigger that
          -- stamped now() on every write.
          AND pg_get_functiondef(p.oid) LIKE '%NEW.terms_accepted_at := OLD.terms_accepted_at%'
          AND pg_get_functiondef(p.oid) LIKE '%NEW.marketing_opt_in_at := OLD.marketing_opt_in_at%')
    -- Withdrawal must reach NULL exactly. A trigger that only ever stamped forward would
    -- satisfy every clause above and leave consent impossible to withdraw, which is the
    -- half that is non-compliant rather than merely wrong.
    UNION ALL SELECT '1016_profile_consent','marketing withdrawal can reach NULL',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) LIKE '%NEW.marketing_opt_in_at := NULL%')
    UNION ALL SELECT '1001_profile_completion','MIN_SIGNUP_AGE 13 is enforced in the trigger',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) ILIKE '%interval ''13 years''%'
          AND pg_get_functiondef(p.oid) ILIKE '%UNDERAGE%')
    -- ─── BRANCH (f): age_ineligible IS ONE-WAY, AND A CLIENT FIX NOW LEANS ON IT ──
    --
    -- Registered 2026-09-13, when App.js stopped deriving the under-13 block from
    -- session state and started deriving it from profiles.age_ineligible. Before that,
    -- the flag gated nothing — the block died with the process — so nobody had reason to
    -- assert the guard that keeps the flag honest. Now the whole control is: the client
    -- writes the flag once, and cannot write it back.
    --
    -- If this goes red, a modified client clears its own flag and the age screen becomes
    -- a formality again. Section C sees the function NAME; a CREATE OR REPLACE that drops
    -- one branch creates no named object and is invisible to every other section here.
    --
    -- Anchored on CODE SHAPES, never bare words: pg_get_functiondef returns the comments,
    -- and this branch's own prose says "the client sets the flag, and the same client
    -- clears it" — which contains every word a loose token would look for. The two-column
    -- comparison and the quoted RAISE literal appear in code and nowhere else.
    --
    -- NULL-safety is structural rather than asserted: 20261001 declares the column
    -- `boolean NOT NULL DEFAULT false`, so `OLD.age_ineligible AND NOT NEW...` can never
    -- evaluate to NULL and silently skip the RAISE. If that NOT NULL is ever dropped,
    -- section B still reports the column as present and this token still passes — so drop
    -- it and this guard goes quiet without going red. Keep the two together.
    UNION ALL SELECT '1001_profile_completion','age_ineligible is one-way for non-admins (the under-13 block leans on it)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='check_profile_name_content'
          AND pg_get_functiondef(p.oid) LIKE '%OLD.age_ineligible AND NOT NEW.age_ineligible%'
          AND pg_get_functiondef(p.oid) LIKE '%age_ineligible is admin-only once set%')
    -- The NOT NULL the branch above depends on, asserted where it can actually go red.
    UNION ALL SELECT '1001_profile_completion','profiles.age_ineligible is NOT NULL (branch (f) is NULL-blind without it)',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='profiles'
          AND column_name='age_ineligible' AND is_nullable='NO')
    -- (5) An ABSENCE, and the loudest failure in this slice lands on SIX UNRELATED
    -- SURFACES. blocked_terms feeds contains_blocked_term(), which every UGC content
    -- trigger calls, so a reserved role word in there rejects ordinary reviews,
    -- questions, answers, facility descriptions, change requests and place submissions
    -- app-wide. No existence section can express an absence.
    UNION ALL SELECT '1001_profile_completion','reserved role words are NOT in blocked_terms',
      NOT EXISTS(SELECT 1 FROM public.blocked_terms
        WHERE term IN ('ada','oli','maki','destek','support','admin','moderator','official','resmi'))
    -- (6) DERIVED policy counts, not name lists. institutions must have EXACTLY ONE
    -- (read); a second is almost certainly a write policy, which makes a
    -- service-role-only table client-writable. reserved_names must have EXACTLY TWO. If
    -- a third is ever legitimate, bump the number here IN THE SAME COMMIT and say why —
    -- that edit is the review moment a name list never creates.
    UNION ALL SELECT '1001_profile_completion','institutions has exactly 1 policy, reserved_names exactly 2',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='institutions') = 1
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='reserved_names') = 2
    -- (7) The RPC is authenticated-only AND guards guests in its own body. BOTH halves,
    -- because in Supabase the 'authenticated' role INCLUDES anonymous sessions — the
    -- grant alone does not exclude them. The whole argument for allowing this one RPC
    -- past the frozen whitelist rests on these two facts; if either goes red, the
    -- argument no longer holds and the function should be re-reviewed, not re-granted.
    -- aclexplode, NOT has_function_privilege(): the latter RAISES on a function that
    -- does not exist, and absence must be REPORTABLE here rather than turning the whole
    -- drift report into a hard error on a database that has not applied 20261002.
    UNION ALL SELECT '1002_display_name_rpc','display_name_available is authenticated-only and guards anonymous sessions',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='display_name_available'
          AND pg_get_functiondef(p.oid) ILIKE '%is_anonymous_session%')
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public' AND p.proname='display_name_available'
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))

    -- ══ Slice 4 — the student list (20261026). FOUR tokens. ═════════════════
    --
    -- (1) THE COLUMN LIST, pinned to the exact rendering. This is the whole privacy claim
    -- of the slice: six columns leave get_student_list and no client can ask for a
    -- seventh. Section C only asserts the function EXISTS, and a function that has grown
    -- `phone text` exists just as well.
    --
    -- THIS TOKEN IS THE ONLY THING WATCHING THIS SURFACE. The profiles policy count above
    -- cannot see a SECURITY DEFINER function — a DEFINER function bypasses RLS by
    -- definition, so every policy-shaped check in this file is blind to it. If someone
    -- adds a column to the RETURNS TABLE, every other row in this report stays green.
    --
    -- Pinned as a STRING rather than parsed: pg_get_function_result renders canonically,
    -- and comparing the rendered form to the expected form is the reading that needs no
    -- decoding — the lesson from the tgargs token that tried to decode BYTEA by hand.
    UNION ALL SELECT '1026_student_education','get_student_list returns EXACTLY the six agreed columns',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='get_student_list'
          AND pg_get_function_result(p.oid) =
              'TABLE(user_id uuid, display_name text, avatar_url text, subject_name text, study_start_year smallint, study_end_year smallint)')
    -- (2) Both functions authenticated-only, SECURITY DEFINER, search_path pinned, and
    -- guarding anonymous sessions. `authenticated` INCLUDES guests in Supabase, so the
    -- grant is not the guard — the body is. A DEFINER function with a mutable search_path
    -- is a privilege-escalation surface on top of a privacy one.
    UNION ALL SELECT '1026_student_education','student-list RPCs: DEFINER, search_path pinned, guest-guarded, no anon EXECUTE',
      (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname IN ('get_student_list','can_see_student_lists')
          AND p.prosecdef
          AND p.proconfig::text ILIKE '%search_path=public%'
          AND pg_get_functiondef(p.oid) ILIKE '%is_anonymous_session%') = 2
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public' AND p.proname IN ('get_student_list','can_see_student_lists')
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))
    -- (3) content_reports admits 'profile' — the report path behind the first surface in
    -- the app that shows a stranger's name. Derived from the constraint text rather than
    -- compared to a remembered spelling: `IN (...)` and `= ANY (ARRAY[...])` are the same
    -- constraint printed two ways, and pinning either would fail on a correct database.
    UNION ALL SELECT '1026_student_education','content_reports admits the 5 old types plus profile, message, vehicle and listing',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.content_reports')
          AND c.conname = 'content_reports_content_type_check')
      = ARRAY['answer','facility','listing','message','place','profile','question','review','vehicle']
    -- ► BUMPED FROM 8 TO 9 BY 20261183 ('listing', Bandabuliya), same commit as the widened CHECK; red until it applies.
    -- ► BUMPED FROM 7 TO 8 BY 20261166 ('vehicle'), same commit as the widened CHECK; red until it applies.
    -- ► BUMPED FROM 6 TO 7 BY 20261029, in the same commit that widened the CHECK. The
    --   edit is the review moment, and it is the whole argument for pinning the derived
    --   array instead of a remembered name: this row went red the moment 'message' was
    --   admitted, which is what made somebody look.
    -- (4) A PERSON IS NEVER AUTO-HIDDEN. auto_hide_reported_content fires at 3 distinct
    -- reporters; three coordinated accounts erasing anyone from every list in the app is a
    -- brigading weapon, not a safeguard. Profile reports go to admin triage only.
    --
    -- Anchored on `UPDATE profiles` — a CODE SHAPE, never the word "profile". pg_get_
    -- functiondef returns the COMMENTS too, and a token forbidding the word would forbid
    -- its own explanation: the only way to make it green would be to delete the comment
    -- telling the next reader not to add the branch. That mistake is documented twice in
    -- this file already and was made anyway.
    -- Paired with a POSITIVE on all five branches it SHOULD have, so a body that lost its
    -- work entirely cannot satisfy the negative half by being empty.
    -- (5) THE TABLE THAT HOLDS ONE USER'S DATA FOR ANOTHER TO SEE. Two permissive
    -- SELECT policies and no more, each owner- or admin-scoped, plus the three anon
    -- blocks. The leak this forbids is concrete: reviews.customer_id is publicly
    -- readable, so `reviews?select=profiles(*,student_education(*))` walks any wider
    -- policy and hands a stranger's study history to anyone who can read a review.
    -- DERIVED counts, not a name list — a policy nobody thought of is the whole risk.
    UNION ALL SELECT '1026_student_education','student_education: RLS on, 2 owner/admin SELECT policies, 3 anon blocks',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c
                 WHERE c.oid = to_regclass('public.student_education')), false)
      AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='public' AND tablename='student_education'
              AND permissive='PERMISSIVE' AND cmd IN ('SELECT','ALL')) = 2
      AND NOT EXISTS (SELECT 1 FROM pg_policies
            WHERE schemaname='public' AND tablename='student_education'
              AND permissive='PERMISSIVE' AND cmd IN ('SELECT','ALL')
              AND qual NOT ILIKE '%auth.uid()%' AND qual NOT ILIKE '%is_admin%')
      AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='public' AND tablename='student_education'
              AND permissive='RESTRICTIVE') = 3
    -- (6) "Current" is derived from study_end_year IS NULL, and that is only a definition
    -- while at most one row per person can be open. Lose this index and every consumer of
    -- "are they still there" silently starts guessing — including get_student_list's
    -- collapse, which would then pick between two open rows arbitrarily.
    UNION ALL SELECT '1026_student_education','one open enrolment per person (partial unique index)',
      EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public'
              AND indexname='student_education_one_open_per_user'
              AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%study_end_year IS NULL%')
    -- (7) The future-end-year trigger MOVED to the new table. 20261024's token asserts it
    -- on profiles and stays correct until 20261027 drops that one; this asserts the new
    -- binding. Both are true between 26 and 27, which is exactly the window.
    UNION ALL SELECT '1026_student_education','check_profile_study_years is bound to student_education',
      EXISTS(SELECT 1 FROM pg_trigger
              WHERE tgrelid = to_regclass('public.student_education')
                AND tgname = 'check_student_education_years' AND NOT tgisinternal)
    UNION ALL SELECT '1026_student_education','auto_hide_reported_content has NO profile branch (and still has its five)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='auto_hide_reported_content'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%UPDATE profiles%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE reviews%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE questions%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE answers%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE facilities%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE places%')
    -- (8) search_content must NEVER grow a student_education arm. MODULE_FLAGS does not
    -- gate search (CLAUDE.md), search_content is SECURITY INVOKER but its facilities/places
    -- arms are readable by anon — so an arm over this table would publish the student list
    -- to signed-out visitors, defeating the guest guard, the reciprocity rule and the six-
    -- column limit in one step. The rule was written as a comment in 20261026; a comment is
    -- not a check.
    --   Anchored to the CODE SHAPE 'from student_education', not the bare table name:
    --   pg_get_functiondef() returns the comments too (the 0827 token), and a future
    --   comment saying "deliberately no student_education arm" must not fail this.
    --   Paired with a positive so it cannot go green by the function ceasing to exist.
    UNION ALL SELECT '1026_student_education','search_content has NO student_education arm',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='search_content'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%from student\_education%'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%join student\_education%'
          AND pg_get_functiondef(p.oid) ILIKE '%from facilities%')
    -- (9) The transition trigger IGNORES ECHOES. `AFTER UPDATE OF <cols>` fires when a
    -- column is in the SET LIST, not when its value changes, and the live app spreads the
    -- whole affiliation patch into every save. After the OTA those profiles columns go
    -- stale, so without this guard a straggler on old JS editing their PHONE NUMBER would
    -- re-send a stale institution_id and retire the enrolment they had just added in the
    -- new app — the safety net destroying the thing it exists to protect, in exactly the
    -- window it exists for. Anchored on the comparison itself, which no comment contains.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "mirror_profile_affiliation is a no-op on an unchanged write".
    --   the transition trigger and its function are dropped; the window it covered is closed.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    -- ⚠ RETIRED 2026-09-20 by 20261027: "mirror_profile_affiliation NEVER deletes, and respects mirror_owned".
    --   same — the function is gone. mirror_owned itself STAYS and keeps its own 1026 token.
    --   Retired rather than left to go red: a drift report carrying a known-stale row
    --   teaches the reader to skim, and the next real MISSING is skimmed with it.
    UNION ALL SELECT '1026_student_education','student_education.mirror_owned DEFAULTs to false',
      EXISTS(SELECT 1 FROM information_schema.columns
              WHERE table_schema='public' AND table_name='student_education'
                AND column_name='mirror_owned' AND column_default = 'false'
                AND is_nullable = 'NO')
    -- ══ Slice 5 — the profile page (20261028). TWO tokens. ══════════════════
    --
    -- A SIBLING of the 1026 DEFINER token, NOT an extension of it — deliberately. The
    -- tempting move was to bump that token's count from 2 to 3 and have one row own "the
    -- student-hub RPCs are safe". It would misattribute: a database with 26 applied and
    -- 28 not yet would go red on a 1026 row while 20261026 is perfectly correct, which is
    -- the known-stale row this file warns about twice. One owner per FACT, and these are
    -- two facts about two migrations.
    --
    -- (1) THE COLUMN LIST. Same reasoning as get_student_list's, and the same blindness
    -- it exists to cover: a SECURITY DEFINER function bypasses RLS by definition, so
    -- every policy-shaped check in this file — including the profiles policy count — is
    -- structurally unable to see it. If somebody adds `phone text` to the RETURNS TABLE,
    -- this row is the only one in the whole report that moves.
    --   Eight columns, not six: the profile page shows one row per ENROLMENT, so it adds
    --   institution_name and level. It adds no new FACT about a person — level is
    --   profiles.student_level per enrolment, already disclosed as "study level".
    UNION ALL SELECT '1028_student_profile','get_student_profile returns EXACTLY the eight agreed columns',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='get_student_profile'
          AND pg_get_function_result(p.oid) =
              'TABLE(user_id uuid, display_name text, avatar_url text, institution_name text, level text, subject_name text, study_start_year smallint, study_end_year smallint)')
    -- (2) DEFINER, search_path pinned, guest-guarded, reciprocity-gated, and no anon
    -- EXECUTE. `authenticated` INCLUDES anonymous sessions in Supabase, so the grant is
    -- not the guard — the body is. can_see_student_lists() is asserted BY NAME here
    -- because reusing it is the design: a second copy of the reciprocity rule is a second
    -- thing to drift, and the copy that drifts is the one that lets somebody lurk.
    UNION ALL SELECT '1028_student_profile','get_student_profile: DEFINER, search_path pinned, guest-guarded, reciprocity-gated, no anon EXECUTE',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='get_student_profile'
          AND p.prosecdef
          AND p.proconfig::text ILIKE '%search_path=public%'
          AND pg_get_functiondef(p.oid) ILIKE '%is_anonymous_session%'
          AND pg_get_functiondef(p.oid) ILIKE '%can_see_student_lists%')
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public' AND p.proname='get_student_profile'
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))

    -- ══ Slice 6: messaging (20261029) ═══════════════════════════════════════
    -- Written as SIBLINGS of the 1026/1028 tokens, never as extensions of them, so a
    -- database carrying 26 and 28 but not 29 shows red on 1029 rows only and does not
    -- misattribute the failure to a migration that is perfectly applied.
    --
    -- (1) ► THE LOAD-BEARING ONE. Every rule in slice 6 — accept-first, the 1000-char
    -- cap, the age rule, the snapshotted sender, a permanent decline — is a statement
    -- about WHICH COLUMNS MAY CHANGE AND WHEN, and RLS has no column dimension, so none
    -- of them can be expressed as a write policy. They hold only because the DEFINER
    -- functions own the only write path. One GRANT undoes all of it silently, and a
    -- missing grant creates NO NAMED OBJECT, so section G cannot see this: it is the only
    -- row in the report that can.
    -- DERIVED from role_table_grants, not a remembered list of who was granted what.
    UNION ALL SELECT '1029_student_messaging','NOBODY holds INSERT or DELETE on conversations/messages/conversation_attempts',
      (SELECT count(*) FROM information_schema.role_table_grants
        WHERE table_schema='public'
          AND table_name IN ('conversations','messages','conversation_attempts')
          AND privilege_type IN ('INSERT','DELETE')
          AND grantee IN ('anon','authenticated','PUBLIC')) = 0
    -- (2) The ONE update anybody holds, and the trigger that keeps it to the moderation
    -- columns. Granting UPDATE is column-blind; guard_message_immutable is what stops an
    -- admin (or a future policy widening) rewriting what somebody said.
    -- Anchored on `MESSAGE_IMMUTABLE`, a code shape, never on the word "immutable" —
    -- pg_get_functiondef returns the COMMENTS, and this file has already shipped a token
    -- that forbade its own explanation once.
    UNION ALL SELECT '1029_student_messaging','messages: UPDATE granted to authenticated ONLY, and bodies are immutable',
      (SELECT count(*) FROM information_schema.role_table_grants
        WHERE table_schema='public' AND table_name='messages'
          AND privilege_type='UPDATE' AND grantee IN ('anon','PUBLIC')) = 0
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='guard_message_immutable'
          AND pg_get_functiondef(p.oid) LIKE '%MESSAGE_IMMUTABLE%')
      AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.messages')
                  AND tgname='msg_40_immutable' AND NOT tgisinternal)
    -- (3) ► THE AGE RULE MUST FAIL CLOSED. The naive form — NOT (sender is adult AND
    -- recipient is minor) — ALLOWS every null date_of_birth, because an unknown sender is
    -- not "adult" and the rule simply never fires. may_initiate_by_age is therefore
    -- written as a positive ALLOW with two named escapes and a bare RETURN false at the
    -- end; if that default ever inverts, adults reach children and nothing else here
    -- would notice. `npm run profile:check` asserts the same shape against the FILE; this
    -- asserts it against the DATABASE, which is the half that is actually running.
    -- ► 20261164 moved the 18 into private.is_adult_on(); this token now asserts the CALL, and the
    --   20261164 H token asserts the helper's own 18 and boundaries. Red until 20261164 applies.
    UNION ALL SELECT '1029_student_messaging','may_initiate_by_age: DEFINER, ages via private.is_adult_on(), and falls through to RETURN false',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='may_initiate_by_age'
          AND p.prosecdef
          AND p.proconfig::text ILIKE '%search_path=public%'
          AND p.prosrc LIKE '%NOT private.is_adult_on(v_sender, current_date)%'
          AND p.prosrc LIKE '%private.is_adult_on(v_recipient, current_date)%'
          AND p.prosrc NOT LIKE '%18 years%'
          AND p.prosrc ~ 'RETURN false;\s*END;\s*$')
    -- (4) Enforced TWICE, and the second one is the point: a rule living only inside one
    -- function lasts exactly until somebody writes a second way to insert a message.
    UNION ALL SELECT '1029_student_messaging','the age rule is enforced in the RPC AND on the table',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='start_conversation'
          AND pg_get_functiondef(p.oid) LIKE '%may_initiate_by_age(%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='enforce_message_age_rule'
          AND pg_get_functiondef(p.oid) LIKE '%may_initiate_by_age(%')
      AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.messages')
                  AND tgname='msg_20_age_rule' AND NOT tgisinternal)
    -- (5) FIRING ORDER, pinned as one string. Triggers of a kind fire ALPHABETICALLY, so
    -- the numeric prefixes are a decision and not decoration — and a rename that reorders
    -- them creates no missing object for section D to find.
    UNION ALL SELECT '1029_student_messaging','the five messages triggers, in the firing order the prefixes declare',
      (SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger
        WHERE tgrelid = to_regclass('public.messages') AND NOT tgisinternal)
      = 'msg_10_stamp_sender,msg_20_age_rule,msg_30_ugc_screen,msg_40_immutable,msg_50_touch_conversation'
    -- (6) Screening REUSES check_ugc_on_insert with the 'body' argument. No new matcher:
    -- the function reads to_jsonb(NEW) ->> TG_ARGV[0], which is why a table it has never
    -- seen needs no change to it. Read through pg_get_triggerdef, which renders canonical
    -- SQL — tgargs is BYTEA with NULL-terminated arguments and decoding it by hand is how
    -- a check ends up searching a hex string for a word that cannot be in one.
    UNION ALL SELECT '1029_student_messaging','messages are screened by the EXISTING matcher, bound to body',
      EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.messages')
              AND tgname='msg_30_ugc_screen' AND NOT tgisinternal
              AND pg_get_triggerdef(oid) LIKE '%check_ugc_on_insert(%body%)%')
    -- (7) ► ONE LIVE THREAD PER PAIR, AND THE INDEX MUST BE PARTIAL. Made non-partial,
    -- every leave and every decline becomes a permanent invisible mutual block: the
    -- settled row holds the pair's only slot forever, and the pair can never speak again.
    -- Nothing would error; two people would simply find they cannot start a conversation.
    UNION ALL SELECT '1029_student_messaging','conversations_one_live_per_pair is UNIQUE and PARTIAL on the settled columns',
      EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public'
              AND indexname='conversations_one_live_per_pair'
              AND indexdef ILIKE '%UNIQUE%'
              AND indexdef ILIKE '%declined_at IS NULL%'
              AND indexdef ILIKE '%closed_at IS NULL%')
    -- (8) ► ADMIN SEES A REPORTED MESSAGE, NOT A THREAD AND NOT THE TABLE. A report is
    -- what opens the door. Both halves, because either alone certifies a blind spot: no
    -- policy on `conversations` mentions is_admin at all (thread metadata is never
    -- readable in bulk), and every admin policy on `messages` is scoped by a
    -- content_reports EXISTS. A blanket is_admin() here is a wiretap, not a moderation
    -- tool, and it is one word away at all times.
    UNION ALL SELECT '1029_student_messaging','admin reads ONLY reported messages, and no conversation metadata at all',
      NOT EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='conversations' AND qual ILIKE '%is_admin%')
      AND NOT EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='messages'
          AND qual ILIKE '%is_admin%' AND qual NOT ILIKE '%content_reports%')
      AND EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='messages'
          AND qual ILIKE '%is_admin%' AND qual ILIKE '%content_reports%')
    -- (9) DERIVED policy counts. 4 / 6 / 4, printed by the migration's own DO block. If a
    -- legitimate new policy takes one of these up, bump it HERE and say why — that edit is
    -- the review moment a name list never creates.
    UNION ALL SELECT '1029_student_messaging','messaging RLS: on, and policy counts are 4 / 6 / 4',
      COALESCE((SELECT bool_and(c.relrowsecurity) FROM pg_class c
                 WHERE c.oid IN (to_regclass('public.conversations'),
                                 to_regclass('public.messages'),
                                 to_regclass('public.conversation_attempts'))), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='conversations') = 4
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='messages') = 6
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='conversation_attempts') = 4
    -- (10) The initiator must NOT be able to see that they were declined — "reads as no
    -- reply" is the whole design, and it is one clause in one policy.
    UNION ALL SELECT '1029_student_messaging','a declined thread is hidden from its initiator, and a left one from the leaver',
      EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='conversations' AND cmd='SELECT'
          AND qual ILIKE '%declined_at IS NULL%' AND qual ILIKE '%closed_by%')
    -- (11) conversation_attempts is ADMIN-READ ONLY. An initiator who could list their own
    -- refusals has an oracle for who blocked them, which is the thing the generic refusal
    -- exists to prevent — undone by a SELECT policy nobody thought about.
    UNION ALL SELECT '1029_student_messaging','conversation_attempts is admin-read only (no author SELECT)',
      NOT EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='conversation_attempts'
          AND permissive='PERMISSIVE' AND cmd IN ('SELECT','ALL')
          AND qual NOT ILIKE '%is_admin%')
    -- (12) notify_new_message is callable by NOBODY. A push sender anyone can call is a
    -- push sender anyone can aim at a stranger's lock screen, with text of their choosing.
    UNION ALL SELECT '1029_student_messaging','notify_new_message is EXECUTE-able by no client role',
      NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public' AND p.proname='notify_new_message'
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated')))
    -- (13) ONE reciprocity rule, not two. can_see_student_lists DELEGATES to
    -- is_listed_student; if somebody re-inlines the predicate, the two copies drift and
    -- the copy that drifts is the one that lets somebody lurk.
    UNION ALL SELECT '1029_student_messaging','can_see_student_lists delegates to is_listed_student (one copy of the rule)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='can_see_student_lists'
          AND pg_get_functiondef(p.oid) LIKE '%is_listed_student(%'
          AND pg_get_functiondef(p.oid) ILIKE '%is_anonymous_session%')
    -- (14) NEGATIVE: search_content must never grow a messages arm. MODULE_FLAGS does not
    -- gate search, and a private message surfacing in global search is the single worst
    -- failure this slice could have. Anchored on the code shapes `FROM messages` and
    -- `JOIN messages`, never the bare word — pg_get_functiondef returns the comments, and
    -- a token forbidding the word would forbid this explanation.
    UNION ALL SELECT '1029_student_messaging','search_content has NO messages arm (and still has its own)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='search_content'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%FROM messages%'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%JOIN messages%'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%FROM conversations%'
          AND pg_get_functiondef(p.oid) ILIKE '%FROM facilities%')
    -- (15) NEGATIVE: no auto-hide branch for messages. A message has exactly two people
    -- who can see it and auto_hide_reported_content fires at THREE distinct reporters, so
    -- a branch would be dead code that reads as a safeguard. `UPDATE messages` is the code
    -- shape; the word "message" appears in that function's prose already.
    UNION ALL SELECT '1029_student_messaging','auto_hide_reported_content has NO messages branch (3 reporters is unreachable for 2 people)',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='auto_hide_reported_content'
          AND pg_get_functiondef(p.oid) NOT ILIKE '%UPDATE messages%'
          AND pg_get_functiondef(p.oid) ILIKE '%UPDATE reviews%')
    -- ══ blocks.origin + the named blocked list (20261032) ═══════════════════
    -- The COLUMN and the FUNCTION are named objects and are registered in E/G as usual.
    -- This token exists for the one thing neither of those can see: WHETHER THE NAME IS
    -- STILL WITHHELD SERVER-SIDE.
    --
    -- list_my_blocks() returns display_name only inside a CASE on origin = 'person'. An
    -- edit that "simplifies" that to a plain p.display_name keeps the same signature, the
    -- same grants and the same name — every existing check stays green — and starts
    -- handing the client the identity of anonymous review authors. That is the single line
    -- worth a token here.
    --
    -- Both halves of the default too: a DEFAULT that stopped being 'content' would make an
    -- unclassified row NAMED, which is the direction that leaks, and a reverted DEFAULT
    -- creates no named object at all.
    UNION ALL SELECT '1032_blocks_origin','blocked names are withheld server-side, and origin still defaults to content',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='list_my_blocks'
          AND pg_get_functiondef(p.oid) ILIKE '%CASE WHEN b.origin%'
          AND pg_get_functiondef(p.oid) ILIKE '%auth.uid()%')
      AND EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='blocks' AND column_name='origin'
          AND column_default LIKE '%content%')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='block_user'
          AND pg_get_functiondef(p.oid) ILIKE '%''person''%')
    -- ══ an anonymous review stops carrying its author (20261033) ════════════
    -- NOTHING ELSE IN THIS FILE CAN SEE THIS. A privilege is not a named object: sections
    -- A-G would all read OK against a database where reviews.customer_id is handed to
    -- every signed-out visitor, which is the state prod is in until 20261033 is applied.
    --
    -- Why it matters: reviews is the only TRULY public table carrying a person's uuid, and
    -- get_student_list() returns (user_id, display_name). Join them and an anonymous review
    -- of a dentist, a clinic or a psychiatric hospital acquires a named author. That is a
    -- health disclosure about an identified person, inferred from data they published
    -- believing reviews are anonymous — which they are on every screen that renders them.
    --
    -- A DERIVED COUNT, 8 columns x 2 roles, never a list of the eight names. A name list
    -- goes quiet about whatever it forgot to name; this has a red to go to.
    --
    -- WHAT EACH CLAUSE ACTUALLY CATCHES — they are not redundant, and getting the reason
    -- wrong is how the next reader deletes one of them:
    --
    --   • THE COUNT sees a surviving TABLE-level grant. It EXPANDS a table grant (relacl)
    --     into one row per column, as information_schema.column_privileges does, so the broken
    --     `REVOKE SELECT (customer_id) …` (which leaves the table grant intact) reads
    --     9 x 2 = 18 here, not 16. It also catches a lost column grant (14) and a future
    --     ADD COLUMN that somebody granted (18) — and that edit is the review moment.
    --   • Read from pg_attribute.attacl / pg_class.relacl, NOT information_schema.column_privileges:
    --     that view shows only privileges the CURRENT role grants or holds, so run as
    --     supabase_read_only_user it counted 0 and went red on an unchanged database
    --     (2026-10-04, migration-status workflow). The catalogs read the same for every role.
    --   • has_column_privilege sees what the count CANNOT: the count filters on
    --     grantee IN ('anon','authenticated'), so a grant made to PUBLIC, or reaching these
    --     roles through role membership, never appears in it as a row at all.
    --     has_column_privilege resolves inherited privilege and answers the real question.
    UNION ALL SELECT '1033_reviews_author_not_public','reviews exposes 8 columns to anon/authenticated, and customer_id is not one',
      (SELECT count(*) FROM (
         SELECT a.attname, r.rolname FROM pg_attribute a
           CROSS JOIN LATERAL aclexplode(a.attacl) x JOIN pg_roles r ON r.oid = x.grantee
          WHERE a.attrelid = to_regclass('public.reviews') AND a.attnum > 0 AND NOT a.attisdropped
            AND x.privilege_type = 'SELECT' AND r.rolname IN ('anon','authenticated')
         UNION
         SELECT a.attname, r.rolname FROM pg_class c
           CROSS JOIN LATERAL aclexplode(c.relacl) x JOIN pg_roles r ON r.oid = x.grantee
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          WHERE c.oid = to_regclass('public.reviews')
            AND x.privilege_type = 'SELECT' AND r.rolname IN ('anon','authenticated')) s) = 16
      AND NOT has_column_privilege('anon', 'public.reviews', 'customer_id', 'SELECT')
      AND NOT has_column_privilege('authenticated', 'public.reviews', 'customer_id', 'SELECT')
    -- The replacement reads, asserted for the properties a C-section name check cannot see.
    -- admin_content_author resolves the author of ANY content type, so an ungated copy is a
    -- deanonymiser with a friendly name — strictly worse than the column it replaced.
    UNION ALL SELECT '1033_reviews_author_not_public','both replacement reads are DEFINER, search_path pinned, admin_content_author gated, no anon EXECUTE',
      (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname IN ('get_my_review','admin_content_author')
          AND p.prosecdef AND p.proconfig::text ILIKE '%search_path=public%') = 2
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='admin_content_author'
          AND pg_get_functiondef(p.oid) LIKE '%is_admin()%')
      AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public' AND p.proname IN ('get_my_review','admin_content_author')
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))

    -- ══ anon cannot fire the go-live blast (20261034) ═══════════════════════
    -- Grants create no named object, so E/F/G cannot see this and only a behaviour token
    -- separates an applied database from one where anon can still push every waiting user
    -- and burn the list. THREE clauses, and each fails differently on purpose:
    --   1. anon holds EXECUTE on neither function — the fix itself.
    --   2. authenticated KEEPS it on notify_module_waitlist — without this the token would
    --      go green on a database where the admin blast is broken, which is the failure
    --      that looks like success at go-live step 10.
    --   3. the guard reads current_setting('role') — the defence that survives a grant
    --      coming back, which ALTER DEFAULT PRIVILEGES can do without anybody typing GRANT.
    UNION ALL SELECT '1034_waitlist_blast_not_anon','anon cannot EXECUTE the blast or the featured cron; authenticated keeps the blast; guard reads role not uid',
      NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
        LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE n.nspname='public'
          AND p.proname IN ('notify_module_waitlist','process_featured_expiring')
          AND a.privilege_type='EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))
      AND has_function_privilege('authenticated','public.notify_module_waitlist(text)','EXECUTE')
      AND EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_module_waitlist'
          AND pg_get_functiondef(p.oid) LIKE '%current_setting(''role'', true)%')

    -- ══ the age rule needs a caller (20261035) ══════════════════════════════
    -- CREATE OR REPLACE creates no named object, so only behaviour separates an applied
    -- database from one where any anonymous request can ask whether a named user is
    -- under 18. Asserted by CALLING them with no session rather than by reading their
    -- text: a body that mentions auth.uid() and ignores it would pass a text check.
    -- The pair is the point — false for a caller with no session, and the second clause
    -- is what stops "return false always" (which closes the oracle AND kills messaging)
    -- from reading as a pass.
    UNION ALL SELECT '1035_age_oracle_needs_a_caller','may_initiate_by_age and is_listed_student answer false to a caller with no session',
      (SELECT set_config('request.jwt.claims','',true) IS NOT NULL)
      AND public.may_initiate_by_age('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000a2') = false
      AND public.is_listed_student('00000000-0000-4000-8000-0000000000a1') = false
      AND pg_get_functiondef(to_regprocedure('public.may_initiate_by_age(uuid,uuid)')) LIKE '%auth.uid() IS NULL%'
      AND pg_get_functiondef(to_regprocedure('public.is_listed_student(uuid)')) LIKE '%auth.uid() IS NOT NULL%'

    -- ══ a guest is not a caller (20261036) ══════════════════════════════════
    -- 20261035 closed the `anon` role; this closes signInAnonymously(), which is one tap
    -- from a cold start and carries a REAL auth.uid(). Asserted by CALLING as a guest —
    -- a body that reads is_anonymous_session() and ignores it passes any text check.
    -- The claims are set and cleared inside this SELECT; the second clause is the control
    -- that stops "return false always" (which closes the oracle AND kills messaging)
    -- from reading as a pass.
    UNION ALL SELECT '1036_age_oracle_needs_a_real_caller','may_initiate_by_age and is_listed_student refuse a GUEST session, and still answer a real one',
      (SELECT set_config('request.jwt.claims',
         '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated","is_anonymous":true}', true) IS NOT NULL)
      AND public.is_anonymous_session()
      AND public.may_initiate_by_age('00000000-0000-4000-8000-0000000000a2','00000000-0000-4000-8000-0000000000a3') = false
      AND public.is_listed_student('00000000-0000-4000-8000-0000000000a2') = false
      AND (SELECT set_config('request.jwt.claims','',true) IS NOT NULL)
      AND pg_get_functiondef(to_regprocedure('public.may_initiate_by_age(uuid,uuid)')) LIKE '%is_anonymous_session()%'
      AND pg_get_functiondef(to_regprocedure('public.is_listed_student(uuid)')) LIKE '%is_anonymous_session()%'
    -- ══ message push carries routing data (20261031) ════════════════════════
    -- CREATE OR REPLACE creates no named object, so E/F/G are blind to it and only a
    -- behaviour token can tell an applied database from an unapplied one.
    --
    -- Both directions, and the second is the one that matters. UNAPPLIED, a tapped message
    -- notification routes nowhere because the payload has no `data` key. But a careless
    -- REPLACE of this function is the bigger risk: its body carries the nine-language
    -- request copy (with an escaped ZWNJ inside the Persian) and the conditional
    -- truncation ellipsis, and a draft of 20261031 itself very nearly replaced all of it
    -- with a call to a function that does not exist here. Both markers are asserted so
    -- that loss cannot pass as success.
    UNION ALL SELECT '1031_push_data','notify_new_message routes to a conversation, and still speaks nine languages',
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='notify_new_message'
          AND pg_get_functiondef(p.oid) LIKE '%conversation_id%'
          AND pg_get_functiondef(p.oid) LIKE '%''screen''%'
          AND pg_get_functiondef(p.oid) LIKE '%Yeni mesaj isteği%'
          AND pg_get_functiondef(p.oid) LIKE '%200C%'
          AND pg_get_functiondef(p.oid) LIKE '%2026%')
    -- ══ completion check takes the 13+ tick instead of date of birth (20261219) ═══
    -- RETIRES '1030_completion_check' (one count, one owner): that token asserted
    -- ILIKE '%nationality_code%', which 20261219 removes on purpose. Its other halves (no
    -- institution_id, no phone, the surviving arms) are carried here, read from the live
    -- pg_get_constraintdef. THE CONSTRAINT NAME DID NOT CHANGE, so section E is blind to it.
    -- Both directions: the tick arm present AND nationality gone, AND every arm that must
    -- have survived (a constraint rewritten down to nothing would pass the absence half).
    UNION ALL SELECT '1219_completion_check','completion check accepts date_of_birth OR age_confirmed_at, no nationality, and still guards the rest',
      COALESCE((SELECT bool_and(
          pg_get_constraintdef(c.oid) = 'CHECK (((profile_completed_at IS NULL) OR ((first_name IS NOT NULL) AND (last_name IS NOT NULL) AND (display_name IS NOT NULL) AND ((date_of_birth IS NOT NULL) OR ((age_confirmed_at IS NOT NULL) AND (age_ineligible IS NOT TRUE))) AND (region IS NOT NULL) AND (resident_status IS NOT NULL) AND ((resident_status <> ''student''::text) OR (student_level IS NOT NULL)))))'
          OR (
          pg_get_constraintdef(c.oid) ILIKE '%age_confirmed_at%'
          AND pg_get_constraintdef(c.oid) ILIKE '%age_ineligible IS NOT TRUE%'
          AND pg_get_constraintdef(c.oid) ILIKE '%date_of_birth%'
          AND pg_get_constraintdef(c.oid) NOT ILIKE '%nationality%'
          AND pg_get_constraintdef(c.oid) NOT ILIKE '%institution_id%'
          AND pg_get_constraintdef(c.oid) NOT ILIKE '%phone%'
          AND pg_get_constraintdef(c.oid) ILIKE '%first_name%'
          AND pg_get_constraintdef(c.oid) ILIKE '%last_name%'
          AND pg_get_constraintdef(c.oid) ILIKE '%display_name%'
          AND pg_get_constraintdef(c.oid) ILIKE '%region%'
          AND pg_get_constraintdef(c.oid) ILIKE '%resident_status%'
          AND pg_get_constraintdef(c.oid) ILIKE '%student_level%'
          AND pg_get_constraintdef(c.oid) ILIKE '%profile_completed_at%'))
        FROM pg_constraint c
        WHERE c.conrelid = to_regclass('public.profiles')
          AND c.conname='profiles_completion_requires_fields_check'), false)
    -- stamp_age_confirmed_at() body (20261219): CREATE OR REPLACE creates no named object, so only a
    -- behaviour token sees a rewrite. It must keep OLD.age_confirmed_at (the client cannot move a set
    -- value) and is_admin() (only an admin clears it); dropping either lets a client erase or rewrite
    -- the 13+ consent stamp.
    UNION ALL SELECT '1219_age_stamp_body','stamp_age_confirmed_at() keeps OLD.age_confirmed_at and is_admin()',
      COALESCE((SELECT pg_get_functiondef(p.oid) LIKE '%OLD.age_confirmed_at%'
                   AND pg_get_functiondef(p.oid) LIKE '%is_admin()%'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.stamp_age_confirmed_at()')), false)
    -- age_confirmed_at stamp trigger (20261219): timing and enabled state, and the function
    -- is not EXECUTE-able by the API roles. aclexplode, so an absent function reads false
    -- instead of killing the report.
    UNION ALL SELECT '1219_age_stamp_trigger','age_confirmed_at stamp trigger is BEFORE INSERT OR UPDATE OF, enabled, function closed to anon/authenticated',
      COALESCE((SELECT bool_and(pg_get_triggerdef(t.oid) LIKE '%BEFORE INSERT OR UPDATE OF age_confirmed_at%' AND t.tgenabled <> 'D')
                  FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles')
                   AND t.tgname='profiles_age_confirmed_stamp' AND NOT t.tgisinternal), false)
      AND to_regprocedure('public.stamp_age_confirmed_at()') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                      WHERE p.oid = to_regprocedure('public.stamp_age_confirmed_at()')
                        AND (a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated')))
                        AND a.privilege_type = 'EXECUTE')
    -- ══ resident_status narrowed to four (20261006) ═════════════════════════
    -- THE CONSTRAINT NAME DID NOT CHANGE, which is exactly why this token has to
    -- exist. Section E asserts profiles_resident_status_check is PRESENT, and it stays
    -- green word for word over a constraint that still permits 'newcomer' — an
    -- existence check cannot see a value set. This is the only row in the whole report
    -- that can tell a database with 20261006 applied from one without it.
    --
    -- Both directions, because either alone certifies a blind spot: the ABSENCE of
    -- 'newcomer' (the point of the migration) AND the presence of all four survivors
    -- (without which a constraint permitting nothing would pass the absence half). The
    -- value stays 'visiting' while the wizard labels it "Tourist" — do not "fix" the
    -- string here to match the label; constants/profileGate.js holds the same four and
    -- npm run profile:check compares them character-for-character.
    --
    -- pg_get_constraintdef, never the migration file. A constraint definition carries
    -- no comments, so unlike the pg_get_functiondef traps recorded in CLAUDE.md a LIKE
    -- over it matches code and only code.
    UNION ALL SELECT '1006_resident_status','resident_status permits exactly student/working/resident/visiting, NOT newcomer',
      EXISTS(SELECT 1 FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace ns ON ns.oid = t.relnamespace
        WHERE ns.nspname='public' AND t.relname='profiles'
          AND c.conname='profiles_resident_status_check'
          AND pg_get_constraintdef(c.oid) NOT LIKE '%newcomer%'
          AND pg_get_constraintdef(c.oid) LIKE '%''student''%'
          AND pg_get_constraintdef(c.oid) LIKE '%''working''%'
          AND pg_get_constraintdef(c.oid) LIKE '%''resident''%'
          AND pg_get_constraintdef(c.oid) LIKE '%''visiting''%'
          -- The NULL arm. resident_status is NULL for every row whose owner has not
          -- finished the wizard, so losing it rejects every new signup.
          AND pg_get_constraintdef(c.oid) LIKE '%IS NULL%')
    -- 1011. A CONTENT token, not a shape one — the failure class every other section
    -- here is blind to. constants/partners.js pins the Ev Hizmetleri featured card to
    -- this literal id; if the row is deleted the card renders nothing, errors nowhere,
    -- and the module looks exactly as it did before the partnership existed.
    --
    -- Asserts only what survives go-live: the id, the two-district coverage and the four
    -- service types. NOT status — that is 'pending' today and 'active' after AdminScreen
    -- approves it, so a token asserting either value is a token built to go stale, and a
    -- drift report carrying a known-stale row teaches the reader to skim.
    -- ── 1012 partner-only. THREE tokens, none of which any other section can see:
    -- two policy BODIES (the names did not change, so existence proves nothing) and a
    -- DEFAULT. The read policy is the load-bearing one — it is what makes a non-partner
    -- row unreadable, and because search_content is SECURITY INVOKER it is also the only
    -- thing keeping non-partner rows out of global search. If it goes red, the open
    -- directory is back and nothing else in this file would notice.
    UNION ALL SELECT '1012_hs_partner_only','hs_select_public public arm requires is_partner',
      EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='home_services'
          AND policyname='hs_select_public'
          AND qual LIKE '%is_partner%'
          -- Both surviving arms, because the is_partner clause alone would also be
          -- satisfied by a policy that had lost them: an owner must still see their own
          -- row and an admin must still see the queue.
          AND qual LIKE '%owner_id%'
          AND qual LIKE '%admin%')
    -- Self-registration is closed at the API, not only in the UI. A gated form over an
    -- open endpoint means rows arriving into a queue that is also hidden.
    UNION ALL SELECT '1012_hs_partner_only','hs_insert_self WITH CHECK is false (self-registration closed)',
      EXISTS(SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='home_services'
          AND policyname='hs_insert_self' AND with_check = 'false')
    -- The inversion, same as towing_companies.is_active. A revert creates no named object
    -- and is otherwise undetectable; without it a row that omits the column publishes
    -- itself.
    UNION ALL SELECT '1012_hs_partner_only','home_services.is_partner DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='home_services'
          AND column_name='is_partner' AND column_default = 'false')
    -- EXACTLY ONE partner. A count, not a name: if a second partner is added legitimately
    -- this goes red and that edit is the review moment. Bump it in the same commit.
    UNION ALL SELECT '1012_hs_partner_only','exactly 1 home_services row is is_partner',
      (SELECT count(*) = 1 FROM public.home_services
        WHERE to_jsonb(home_services)->'is_partner' = 'true'::jsonb)
    UNION ALL SELECT '1011_tadilart_seed','TadilArt partner row present, covers nicosia+kyrenia, 4 services',
    --
    -- coverage_districts is read through to_jsonb(hs)-> rather than named directly, and
    -- that is not style. QUERY 1 is ONE statement: naming a column that does not exist
    -- yet fails at PLAN time with 42703 and kills the ENTIRE report — on precisely the
    -- database you run this against to find out what is missing. `->` on an absent key
    -- yields NULL, so a DB without 1010 reads STALE/MISSING here and every other row
    -- still prints. service_types predates this work and is named normally.
      (SELECT count(*) = 1 FROM public.home_services hs
        WHERE hs.id = '0496fb4c-4e5d-4e35-a238-dd1fcb402541'
          AND to_jsonb(hs)->'coverage_districts' = '["nicosia","kyrenia"]'::jsonb
          AND cardinality(hs.service_types) = 4)
    -- ── 1044: apple_refresh_tokens is service_role ONLY ─────────────────────────
    -- Reached through to_regclass() and the catalogs, NEVER by bare name: QUERY 1 is one
    -- statement, and naming a table that does not exist yet fails at PLAN time and kills
    -- the whole report on exactly the database you are checking. Absent => NULL => false.
    -- The zero-policy COUNT is the assertion (never "the one policy I remember is absent").
    UNION ALL SELECT '1044_apple_refresh_tokens','apple_refresh_tokens: RLS on and ZERO policies',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.apple_refresh_tokens')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='apple_refresh_tokens') = 0
    -- has_table_privilege resolves INHERITED grants (a PUBLIC grant reaches anon), which a
    -- grantee-filtered count cannot see. Any one privilege for either role fails it.
    UNION ALL SELECT '1044_apple_refresh_tokens','apple_refresh_tokens: anon and authenticated hold NO privilege',
      COALESCE(NOT has_table_privilege('anon', to_regclass('public.apple_refresh_tokens'),
                   'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           AND NOT has_table_privilege('authenticated', to_regclass('public.apple_refresh_tokens'),
                   'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'), false)
    -- The legitimate path: the Edge Function writes as service_role. Without this row, a
    -- table NOBODY can touch would score full marks on the two above.
    UNION ALL SELECT '1044_apple_refresh_tokens','apple_refresh_tokens: service_role can select/insert/update/delete',
      COALESCE(has_table_privilege('service_role', to_regclass('public.apple_refresh_tokens'), 'SELECT')
           AND has_table_privilege('service_role', to_regclass('public.apple_refresh_tokens'), 'INSERT')
           AND has_table_privilege('service_role', to_regclass('public.apple_refresh_tokens'), 'UPDATE')
           AND has_table_privilege('service_role', to_regclass('public.apple_refresh_tokens'), 'DELETE'), false)
    -- Account deletion must take the row with it (delete_own_account is unchanged), and
    -- the CLAUDE.md "revoke first" rule exists BECAUSE of this cascade.
    UNION ALL SELECT '1044_apple_refresh_tokens','apple_refresh_tokens FK to auth.users is ON DELETE CASCADE',
      EXISTS(SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('public.apple_refresh_tokens') AND contype = 'f'
          AND confrelid = 'auth.users'::regclass AND confdeltype = 'c')
    -- ── 1045: places provenance lock ────────────────────────────────────────────
    -- D proves the trigger EXISTS; it cannot see that it fires on UPDATE too. A trigger
    -- recreated as BEFORE INSERT only would pass D and reopen the update path, through
    -- which a customer could put source='visitncy' on their own row and wear the partner
    -- credit. pg_get_triggerdef renders canonical SQL — nothing to decode.
    UNION ALL SELECT '1045_places_source','places_guard_source fires BEFORE INSERT OR UPDATE, per row',
      COALESCE((SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t
                 WHERE t.tgrelid = to_regclass('public.places') AND t.tgname = 'places_guard_source')
               LIKE '%BEFORE INSERT OR UPDATE ON %places FOR EACH ROW%', false)
    -- The body, anchored to CODE shapes (the function carries no comments, so no prose can
    -- satisfy or trip these): service_role passes, a session's INSERT is nulled, a
    -- session's UPDATE keeps the old value.
    UNION ALL SELECT '1045_places_source','places_guard_source: no-session passes, session insert nulled, update keeps old',
      COALESCE(pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%if auth.uid() is null then return new%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.source_id := null%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.source_id := old.source_id%', false)
    -- ── 1209: photo credits are provenance too ──────────────────────────────────
    -- Same function, extended: a session's INSERT gets photo_attribution / photo_credits NULL, a
    -- session's UPDATE keeps the old values (admins included); only a no-session writer (the
    -- seed-explore-photos script, migrations) sets them. Anchored to the code shapes, paired
    -- with the no-session positive the 1045 token also reads. Not a new trigger: the 1045
    -- trigger token above still proves it fires on INSERT and UPDATE.
    UNION ALL SELECT '1209_places_credit_guard','places_guard_source: photo credits — no-session passes, session insert nulled, update keeps old',
      COALESCE(pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%if auth.uid() is null then return new%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.photo_attribution := null%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.photo_credits := null%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.photo_attribution := old.photo_attribution%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_source()')) ILIKE '%new.photo_credits := old.photo_credits%', false)
    -- ── 1155: EEMD official_visit lock + data ───────────────────────────────────
    -- Same shape as 1045: D cannot see that the trigger fires on UPDATE too, and an
    -- INSERT-only trigger would let a claimed café write itself into "Müze & Ören Yeri".
    UNION ALL SELECT '1155_places_official_visit','places_guard_official_visit fires BEFORE INSERT OR UPDATE, per row',
      COALESCE((SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t
                 WHERE t.tgrelid = to_regclass('public.places') AND t.tgname = 'places_guard_official_visit')
               LIKE '%BEFORE INSERT OR UPDATE ON %places FOR EACH ROW%', false)
    UNION ALL SELECT '1155_places_official_visit','places_guard_official_visit: no-session passes, session insert nulled, update keeps old',
      COALESCE(pg_get_functiondef(to_regprocedure('public.places_guard_official_visit()')) ILIKE '%if auth.uid() is null then return new%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_official_visit()')) ILIKE '%new.official_visit := null%'
           AND pg_get_functiondef(to_regprocedure('public.places_guard_official_visit()')) ILIKE '%new.official_visit := old.official_visit%', false)
    -- The merge disabled guard_place_moderation for one statement; it must be enabled ('O').
    UNION ALL SELECT '1155_places_official_visit','guard_place_moderation is enabled',
      COALESCE((SELECT tgenabled = 'O' FROM pg_trigger
                 WHERE tgrelid = to_regclass('public.places') AND tgname = 'guard_place_moderation'), false)
    -- Data: 33 EEMD places (7 closed); the Güzelyurt duplicate hidden. Bump with a reason.
    UNION ALL SELECT '1155_places_official_visit','33 places carry official_visit (7 closed); 613c310f hidden as duplicate',
      -- Through to_jsonb(p), never the bare column: before the apply it does not exist, and a
      -- missing name would kill the whole report instead of reading this row false.
      COALESCE((SELECT count(*) FILTER (WHERE jsonb_typeof(to_jsonb(p)->'official_visit') = 'object') = 33
                   AND count(*) FILTER (WHERE to_jsonb(p)->'official_visit'->>'status' = 'closed') = 7
                   AND count(*) FILTER (WHERE p.id = '613c310f-c118-4668-9ea1-e5b4494164e9' AND p.hidden_reason = 'duplicate') = 1
                  FROM public.places p), false)
    -- ── 1047: search_content reads places ───────────────────────────────────────
    -- Explore has read places since 0822; search kept two arms on the legacy tables, so
    -- any place added since was unfindable. Anchored to code (FROM <table> <alias>): the
    -- places arm's own comment names no table, so no prose can satisfy or trip this.
    UNION ALL SELECT '1047_search_content_places_arm','search_content reads places, not beaches/landmarks',
      COALESCE(pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) ILIKE '%FROM places p%'
           AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%FROM landmarks l%'
           AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%FROM beaches b%', false)
    -- ── 1102: Duyurular ──────────────────────────────────────────────────────────
    -- (1) The pre-launch inversion, twice: a reverted DEFAULT creates no named object, and
    --     either one reverted publishes rows before activation (SOP step 3).
    UNION ALL SELECT '1102_duyurular','announcement_sources.publish + announcements.is_published DEFAULT false',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND column_default = 'false'
          AND ((table_name='announcement_sources' AND column_name='publish')
            OR (table_name='announcements' AND column_name='is_published'))) = 2
    -- (2) announcements: exactly one permissive SELECT policy, and it filters on BOTH published
    --     and unexpired (live rendering of the qual); clients hold no write privilege.
    UNION ALL SELECT '1102_duyurular','announcements: 1 SELECT policy (is_published AND expires_at > now()), RLS on, no client writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.announcements')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='announcements') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='announcements'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND qual LIKE '%is_published%' AND qual LIKE '%expires_at > now()%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.announcements'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.announcements'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('anon', to_regclass('public.announcements'), 'SELECT'), false)
    -- (3) announcement_sources: operational state, no client access at all; positive control:
    --     service_role writes.
    UNION ALL SELECT '1102_duyurular','announcement_sources: RLS on, 0 policies, no anon/authenticated privilege, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.announcement_sources')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='announcement_sources') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.announcement_sources'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.announcement_sources'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('service_role', to_regclass('public.announcement_sources'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- ── 1108: Ehliyet driving schools ────────────────────────────────────────────
    -- (1) The pre-launch inversion: a reverted DEFAULT creates no named object and would
    --     publish a school before activation (SOP step 3).
    UNION ALL SELECT '1108_driving_schools','driving_schools.is_active DEFAULT false',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='driving_schools' AND column_name='is_active'
          AND column_default = 'false') = 1
    -- (1b) licence_classes is NOT NULL DEFAULT '{}' (a reverted DEFAULT creates no named object; the app
    --      reads the column unguarded). Written from the live rendering of the default.
    UNION ALL SELECT '1108_driving_schools','driving_schools.licence_classes NOT NULL DEFAULT empty array',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='driving_schools' AND column_name='licence_classes'
          AND is_nullable = 'NO' AND column_default LIKE '''{}''::text[]%') = 1
    -- (1c) The branch pin source is osm/partner only and two-way (coordinates exist exactly when a source does),
    --      asserted from the live definitions: the E-section names cannot see what they permit.
    UNION ALL SELECT '1108_driving_schools','driving_school_branches: geocode_source is exactly osm/partner and pin <-> source is two-way',
      COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.driving_school_branches') AND c.conname = 'driving_school_branches_geocode_source_check')
        IS NOT DISTINCT FROM ARRAY['osm','partner'], false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE 'CHECK (((lat IS NULL) = (geocode_source IS NULL)))%'
                      FROM pg_constraint c
                     WHERE c.conrelid = to_regclass('public.driving_school_branches') AND c.conname = 'driving_school_branches_provenance_check'), false)
    -- (2) driving_schools: exactly one permissive SELECT policy for anon + authenticated on
    --     is_active; clients hold SELECT only (write privileges none); service_role writes (control).
    UNION ALL SELECT '1108_driving_schools','driving_schools: the is_active SELECT policy, RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.driving_schools')), false)
      -- total policy count RETIRED by 20261271 (partner_off_hide is the second policy; the is_active policy below stays asserted)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='driving_schools'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual = 'is_active')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.driving_schools'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.driving_schools'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.driving_schools'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.driving_schools'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.driving_schools'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- (3) driving_school_branches: one SELECT policy that asks the parent school's is_active,
    --     same grant shape.
    UNION ALL SELECT '1108_driving_schools','driving_school_branches: 1 SELECT policy (parent school active), RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.driving_school_branches')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='driving_school_branches') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='driving_school_branches'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[]
        AND qual LIKE '%driving_schools%' AND qual LIKE '%is_active%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.driving_school_branches'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.driving_school_branches'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.driving_school_branches'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.driving_school_branches'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.driving_school_branches'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- ── EHLIYET-CONTACT-EVENTS:BEGIN (20261109_contact_events_ehliyet.sql; optional, see its drop recipe) ──
    -- The contact_events MODULE vocabulary once 20261109 is applied: an exact SET (contains both
    -- ways), 13 + ehliyet. Red until the file applies. The 1059 13-module token below is
    -- superseded by this one only when the ledger records 20261109 (one count, one owner).
    UNION ALL SELECT '1109_contact_events_ehliyet','contact_events module vocabulary is exactly the 14-module set (incl. ehliyet)',
      COALESCE((SELECT array_agg(DISTINCT m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check') @>
        ARRAY['accommodation','ehliyet','events','explore','garages','grooming','homeServices',
              'hotels','insurance','jobs','pets','studentHub','towing','transport']
      AND (SELECT array_agg(DISTINCT m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check') <@
        ARRAY['accommodation','ehliyet','events','explore','garages','grooming','homeServices',
              'hotels','insurance','jobs','pets','studentHub','towing','transport'], false)
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261112_contact_events_connectivity.sql') -- CONNECTIVITY-CONTACT-EVENTS:supersede (one count, one owner: the 1112 token owns the set once the ledger records it)
    -- The contact_events ACTION vocabulary once 20261109 is applied: an exact SET of ten (the seven
    -- 20261083 left + instagram, facebook, email), contains both ways. The additive 1014/1046/1056/1083
    -- tokens ("permits X") stay green in both states. Red until the file applies. Since 20261115 adds
    -- 'menu' the 1115 action token owns the whole set once the ledger records it (the :supersede line below).
    UNION ALL SELECT '1109_contact_events_ehliyet','contact_events action vocabulary is exactly the 10-action set (incl. instagram, facebook, email)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_action_check')
      IS NOT DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps',
                                 'route_complete','website','whatsapp']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261115_eatery_partners.sql') -- EATERY-CONTACT-EVENTS:supersede (one count, one owner: the 1115 token owns the set once the ledger records it)
    -- ── EHLIYET-CONTACT-EVENTS:END ──
    -- ── CONNECTIVITY-CONTACT-EVENTS:BEGIN (20261112_contact_events_connectivity.sql) ──
    -- KKTCELL handoff taps. Red until the file applies. The module SET is owned here once the ledger
    -- records 20261112 (the 1109 set token above stands down then: one count, one owner).
    UNION ALL SELECT '1112_contact_events_connectivity','contact_events module vocabulary is exactly the 15-module set (incl. connectivity)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
      IS NOT DISTINCT FROM ARRAY['accommodation','connectivity','ehliyet','events','explore','garages','grooming',
                                 'homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261115_eatery_partners.sql') -- EATERY-CONTACT-EVENTS:supersede (one count, one owner: the 1115 token owns the set once the ledger records it)
    -- lang: the nine LANGUAGES keys as full English names, never ISO codes (an exact SET).
    UNION ALL SELECT '1112_contact_events_connectivity','contact_events.lang CHECK is exactly the nine full language names',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_lang_check')
      IS NOT DISTINCT FROM ARRAY['Arabic','English','French','German','Greek','Persian','Russian','Spanish','Turkish']
    -- The column is insertable by both client roles; created_at still by neither (positive control).
    UNION ALL SELECT '1112_contact_events_connectivity','contact_events.lang insertable by anon + authenticated, created_at still not',
      COALESCE((SELECT has_column_privilege('anon', c.oid, 'lang', 'INSERT')
                   AND has_column_privilege('authenticated', c.oid, 'lang', 'INSERT')
                   AND NOT has_column_privilege('anon', c.oid, 'created_at', 'INSERT')
                   AND NOT has_column_privilege('authenticated', c.oid, 'created_at', 'INSERT')
                FROM pg_class c WHERE c.oid = to_regclass('public.contact_events')
                  AND EXISTS (SELECT 1 FROM information_schema.columns
                               WHERE table_schema='public' AND table_name='contact_events' AND column_name='lang')), false)
    -- ── CONNECTIVITY-CONTACT-EVENTS:END ──
    -- ── 1115: Yeme-Icme eatery partners ──────────────────────────────────────────
    -- (1) Pre-launch DEFAULT: a reverted DEFAULT creates no named object and would publish a partner
    --     before activation.
    UNION ALL SELECT '1115_eatery_partners','eatery_partners.is_active DEFAULT false',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_partners' AND column_name='is_active'
          AND column_default = 'false') = 1
    UNION ALL SELECT '1121_eatery_partners_adult_only','eatery_partners.adult_only boolean NOT NULL DEFAULT false (fail-safe default: editorial)',
      COALESCE((SELECT data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false' FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='eatery_partners' AND column_name='adult_only'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_menu_items: currency NOT NULL DEFAULT TRY, is_available NOT NULL DEFAULT true',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_menu_items' AND is_nullable = 'NO'
          AND ((column_name = 'currency' AND column_default LIKE '''TRY''%')
            OR (column_name = 'is_available' AND column_default = 'true'))) = 2
    -- (2) The launch-completeness CHECK, from the live definition: active needs a pin, a logo and a
    --     menu verification date. The E-section name cannot see what it permits.
    UNION ALL SELECT '1115_eatery_partners','eatery_partners_launch_complete_check: active requires lat, logo_path and menu_verified_on',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%NOT is_active%'
                   AND pg_get_constraintdef(c.oid) LIKE '%lat IS NOT NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%logo_path IS NOT NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%menu_verified_on IS NOT NULL%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_launch_complete_check'), false)
    -- (3) The vocabularies, as exact SETS read from the live definitions.
    UNION ALL SELECT '1115_eatery_partners','eatery_partners category is exactly fast_food/restaurant/cafe/bakery/dessert',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_category_check')
      IS NOT DISTINCT FROM ARRAY['bakery','cafe','dessert','fast_food','restaurant']
    UNION ALL SELECT '1115_eatery_partners','eatery_partners region is exactly the seven keys and NULL stays allowed',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_region_check')
      IS NOT DISTINCT FROM ARRAY['famagusta','iskele','karpaz','kyrenia','lefke','morphou','nicosia']
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%region IS NULL%' FROM pg_constraint c
                     WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_region_check'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_partners: geocode_source is exactly osm/partner and pin <-> source is two-way',
      COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_geocode_source_check')
        IS NOT DISTINCT FROM ARRAY['osm','partner'], false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE 'CHECK (((lat IS NULL) = (geocode_source IS NULL)))%'
                      FROM pg_constraint c
                     WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_provenance_check'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_partners opening_hours is validated by towing_hours_valid',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%towing_hours_valid(opening_hours)%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_opening_hours_check'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_menu_items currency is exactly EUR/GBP/TRY; eatery_photos kind is exactly gallery/menu',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([A-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_currency_check')
      IS NOT DISTINCT FROM ARRAY['EUR','GBP','TRY']
      AND (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_photos') AND c.conname = 'eatery_photos_kind_check')
      IS NOT DISTINCT FROM ARRAY['gallery','menu']
    -- (4) One permissive SELECT policy per table (the full set per table is counted, so a dashboard
    --     policy or a write policy turns this red), RLS on, clients SELECT-only, service_role writes.
    UNION ALL SELECT '1115_eatery_partners','eatery_partners: the is_active SELECT policy, RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_partners')), false)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_partners'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual = 'is_active')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.eatery_partners'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_partners'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.eatery_partners'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.eatery_partners'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.eatery_partners'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_menu_items: the is_active SELECT policy (parent partner active), RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_menu_items')), false)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_menu_items'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[]
        AND qual LIKE '%eatery_partners%' AND qual LIKE '%is_active%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.eatery_menu_items'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.eatery_menu_items'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.eatery_menu_items'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    UNION ALL SELECT '1115_eatery_partners','eatery_photos: the is_active SELECT policy (parent partner active), RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_photos')), false)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_photos'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[]
        AND qual LIKE '%eatery_partners%' AND qual LIKE '%is_active%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.eatery_photos'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_photos'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.eatery_photos'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.eatery_photos'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.eatery_photos'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- (5) The bucket: only storage.buckets.public says whether the images render, and zero storage.objects
    --     policies may name it (a SELECT policy would only enable listing). storage.objects stays at the
    --     1042 baseline, which keeps owning that count.
    UNION ALL SELECT '1115_eatery_partners','bucket eatery-images is PUBLIC, 2 MB, jpeg/png/webp, and no storage policy names it',
      COALESCE((SELECT public AND file_size_limit = 2097152 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']
                  FROM storage.buckets WHERE id = 'eatery-images'), false)
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
                      AND COALESCE(qual,'') || COALESCE(with_check,'') LIKE '%eatery-images%')
    -- (6) search_content has NO eatery arm: pre-launch content is searchable the moment a row is active.
    --     Anchored to a code shape (pg_get_functiondef returns comments), paired with the places arm.
    UNION ALL SELECT '1115_eatery_partners','search_content has no eatery arm (and still has the places arm)',
      COALESCE(pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) ILIKE '%FROM places p%'
               AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%FROM eatery_partners%'
               AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%FROM public.eatery_partners%'
               AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%JOIN eatery_partners%'
               AND pg_get_functiondef(to_regprocedure('public.search_content(text,double precision,double precision)')) NOT ILIKE '%JOIN public.eatery_partners%', false)
    -- (7) contact_events vocabularies after 1115, exact SETS. These own both sets once the ledger records
    --     the file; the 1112 module token and the 1109 action token stand down (:supersede lines).
    UNION ALL SELECT '1115_eatery_partners','contact_events module vocabulary is exactly the 16-module set (incl. eatery)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
      IS NOT DISTINCT FROM ARRAY['accommodation','connectivity','eatery','ehliyet','events','explore','garages','grooming',
                                 'homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261165_vehicles.sql') -- CARS-CONTACT-EVENTS:supersede (one count, one owner: the 20261165 token owns the set once the ledger records it)
    UNION ALL SELECT '1115_eatery_partners','contact_events action vocabulary is exactly the 11-action set (incl. menu)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_action_check')
      IS NOT DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu',
                                 'route_complete','website','whatsapp']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261123_eatery_dish_tags_order_whatsapp.sql') -- EATERY-ORDER-WHATSAPP:supersede (one count, one owner: the 1123 token owns the set once the ledger records it)
    -- ── 1116: Yeme-Icme dish photos ───────────────────────────────────────────────
    -- Tokens written from the PG 18 harness rendering (scripts/test-eatery-dish-photos-sql.mjs); prod is an
    -- older major and may render the regex literal / parentheses differently, so they match fragments, never a
    -- whole definition. RLS is UNCHANGED by 1116: the three 1115 policy tokens above stay the owners of the
    -- policy sets; these add the new columns' read path and the CHECK/UNIQUE meanings.
    UNION ALL SELECT '1116_eatery_dish_photos','eatery_menu_items_photo_path_check: NULL or a bucket path with an image extension',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%photo_path IS NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%jpg|jpeg|png|webp%'
                   AND pg_get_constraintdef(c.oid) LIKE '%[a-z0-9-]+%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_photo_path_check'), false)
    UNION ALL SELECT '1116_eatery_dish_photos','eatery_menu_items_photo_size_check: width and height set together, both > 0',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%photo_width IS NULL) = (photo_height IS NULL)%'
                   AND pg_get_constraintdef(c.oid) LIKE '%photo_width > 0%'
                   AND pg_get_constraintdef(c.oid) LIKE '%photo_height > 0%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_photo_size_check'), false)
    UNION ALL SELECT '1116_eatery_dish_photos','eatery_menu_items_photo_size_needs_path_check: no size without a photo',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%photo_width IS NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%photo_path IS NOT NULL%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_photo_size_needs_path_check'), false)
    UNION ALL SELECT '1116_eatery_dish_photos','eatery_photos_partner_path_key is UNIQUE (partner_id, storage_path)',
      COALESCE((SELECT pg_get_constraintdef(c.oid) = 'UNIQUE (partner_id, storage_path)'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_photos') AND c.conname = 'eatery_photos_partner_path_key'), false)
    UNION ALL SELECT '1116_eatery_dish_photos','eatery_menu_items photo columns: text/int/int, nullable, no default; clients SELECT the columns and cannot write them',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_menu_items' AND is_nullable = 'YES' AND column_default IS NULL
          AND ((column_name = 'photo_path' AND data_type = 'text')
            OR (column_name IN ('photo_width','photo_height') AND data_type = 'integer'))) = 3
      AND COALESCE(has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'photo_path', 'SELECT')
               AND has_column_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'photo_path', 'SELECT')
               AND NOT has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'photo_path', 'INSERT,UPDATE,REFERENCES')
               AND NOT has_column_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'photo_path', 'INSERT,UPDATE,REFERENCES')
               AND has_column_privilege('service_role', to_regclass('public.eatery_menu_items'), 'photo_path', 'SELECT,INSERT,UPDATE'), false)
    -- ── 1123: dish-finder tags + contact_events 'order_whatsapp'. Renderings checked against fragments, not whole defs.
    UNION ALL SELECT '20261123_eatery_dish_tags_order_whatsapp','contact_events action vocabulary is exactly the 12-action set (incl. order_whatsapp)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_action_check')
      IS NOT DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu',
                                 'order_whatsapp','route_complete','website','whatsapp']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql') -- EATERY-ORDER-WEBSITE:supersede (one count, one owner: the 1157 token owns the set once the ledger records it)
    UNION ALL SELECT '20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items role/protein/portion CHECK vocabularies are exactly the agreed sets',
      COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_role_check')
        IS NOT DISTINCT FROM ARRAY['dessert','drink','main','sauce','side'], false)
      AND COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_protein_check')
        IS NOT DISTINCT FROM ARRAY['beef','chicken','none','pork','veg'], false)
      AND COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_portion_check')
        IS NOT DISTINCT FROM ARRAY['meal','share','snack'], false)
    UNION ALL SELECT '20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items_tags_check: untagged, main needs portion, other roles must have none',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%role IS NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%''main''::text%'
                   AND pg_get_constraintdef(c.oid) LIKE '%portion IS NOT NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%portion IS NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%protein IS NOT NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%spicy IS NOT NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%''dessert''::text%'
                 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_tags_check'), false)
    UNION ALL SELECT '20261123_eatery_dish_tags_order_whatsapp','eatery_menu_items tag columns: text/text/boolean/text, nullable, no default; clients SELECT them and cannot write them',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_menu_items' AND is_nullable = 'YES' AND column_default IS NULL
          AND ((column_name IN ('role','protein','portion') AND data_type = 'text') OR (column_name = 'spicy' AND data_type = 'boolean'))) = 4
      AND COALESCE(NOT EXISTS (SELECT 1 FROM pg_attribute a
             WHERE a.attrelid = to_regclass('public.eatery_menu_items') AND a.attname IN ('role','protein','spicy','portion') AND NOT a.attisdropped
               AND (NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')
                OR NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
                OR has_column_privilege('anon', a.attrelid, a.attnum, 'INSERT,UPDATE,REFERENCES')
                OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE,REFERENCES')
                OR NOT has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE'))), false)
    UNION ALL SELECT '20261117_crunchy_express_data','crunchy-express has a partner pin, an address, menu_verified_on and >= 1 menu item, once 1117 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261117_crunchy_express_data.sql')
      OR COALESCE((SELECT p.lat IS NOT NULL AND p.geocode_source IS NOT DISTINCT FROM 'partner' AND p.address IS NOT NULL
                          AND p.menu_verified_on IS NOT NULL
                          AND EXISTS (SELECT 1 FROM public.eatery_menu_items i WHERE i.partner_id = p.id)
                     FROM public.eatery_partners p WHERE p.slug = 'crunchy-express'), false)
    UNION ALL SELECT '20261118_crunchy_express_maps_url','crunchy-express maps_url = Google Maps directions to its pin 35.179003,33.357450, once 1118 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261118_crunchy_express_maps_url.sql')
      OR COALESCE((SELECT p.maps_url IS NOT DISTINCT FROM 'https://www.google.com/maps/dir/?api=1&destination=35.179003,33.357450' FROM public.eatery_partners p WHERE p.slug = 'crunchy-express'), false)
    UNION ALL SELECT '20261122_crunchy_express_menu_1020','crunchy-express has the Nachos section and the 5 dishes added 2026-10-20, once 1122 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261122_crunchy_express_menu_1020.sql')
      OR (SELECT count(*) FROM public.eatery_menu_items i JOIN public.eatery_partners p ON p.id = i.partner_id
           WHERE p.slug = 'crunchy-express' AND i.name IN ('Cheeseme Chicken Burger','Crunchy Classic Nachos','Buffalo Nachos','Hot Honey Nachos','Eritilmiş Peynir Sos')) = 5
    -- 1124 Crunchy dish tags (data). ONLY its own half is left: the file is in the ledger. The counts it once asserted
    --     (46 tagged, 26 mains) moved to 1224 below (one count, one owner): 1224 adds 3 tagged dishes, 2 untagged.
    UNION ALL SELECT '20261124_crunchy_express_dish_tags','20261124 (Crunchy dish-finder tags) is in the ledger; the tag counts live in the 20261224 token',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261124_crunchy_express_dish_tags.sql')
    UNION ALL SELECT '20261126_crunchy_express_contacts','crunchy-express phone = whatsapp = +905391161059, once 1126 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261126_crunchy_express_contacts.sql')
      OR COALESCE((SELECT p.phone IS NOT DISTINCT FROM '+905391161059' AND p.whatsapp IS NOT DISTINCT FROM '+905391161059' FROM public.eatery_partners p WHERE p.slug = 'crunchy-express'), false)
    UNION ALL SELECT '20261127_crunchy_express_activate','crunchy-express is_active = true, once 1127 is applied; red later = it was deactivated, review it',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261127_crunchy_express_activate.sql')
      OR COALESCE((SELECT p.is_active IS NOT DISTINCT FROM true
                     FROM public.eatery_partners p WHERE p.slug = 'crunchy-express'), false)
    UNION ALL SELECT '20261152_bidda_badadez_activate','bidda-badadez is_active = true with order_method phone and no whatsapp, once 1152 is applied; red later = it was deactivated or switched to basket orders, review it',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261152_bidda_badadez_activate.sql')
      OR COALESCE((SELECT p.is_active IS NOT DISTINCT FROM true AND to_jsonb(p)->>'order_method' = 'phone' AND p.whatsapp IS NULL
                     FROM public.eatery_partners p WHERE p.slug = 'bidda-badadez'), false)
    UNION ALL SELECT '20261220_crunchy_order_status_on','crunchy-express order_status_enabled = true, once 1220 is applied; red later = order status was switched off for it, review it',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261220_crunchy_order_status_on.sql')
      OR COALESCE((SELECT p.order_status_enabled IS NOT DISTINCT FROM true
                     FROM public.eatery_partners p WHERE p.slug = 'crunchy-express'), false)
    -- 1224 Crunchy menu 2026-11-22 (data). Owns the menu counts: 51 dishes in 10 sections, 49 tagged (29 mains; the Trüf Mayonezli and
    --     Barbekü Soslu hot dogs stay untagged until the owner names the sausage), the 3 new prices, menu_verified_on >= 2026-11-22.
    --     A later menu migration retires this count half (one count, one owner).
    UNION ALL SELECT '20261224_crunchy_express_menu_1122','crunchy-express has 51 dishes in 10 sections (49 tagged, 29 mains), soğan halkası 200/280, Nutella Smash 250, menu_verified_on >= 2026-11-22, once 1224 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261224_crunchy_express_menu_1122.sql')
      OR COALESCE((SELECT count(*) = 51 AND count(DISTINCT i.section) = 10
                          AND count(*) FILTER (WHERE to_jsonb(i)->>'role' IS NOT NULL AND to_jsonb(i)->>'protein' IS NOT NULL AND to_jsonb(i)->>'spicy' IS NOT NULL) = 49
                          AND count(*) FILTER (WHERE to_jsonb(i)->>'role' = 'main') = 29
                          AND count(*) FILTER (WHERE (i.name, i.price) IN (('Acılı Soğan Halkası (8 Adet)', 200::numeric), ('Acılı Soğan Halkası (12 Adet)', 280::numeric), ('Nutella Smash', 250::numeric))) = 3
                          AND count(*) FILTER (WHERE i.section = 'Hot Dogs') = 3
                          AND bool_and(p.menu_verified_on >= DATE '2026-11-22')
                     FROM public.eatery_menu_items i JOIN public.eatery_partners p ON p.id = i.partner_id
                    WHERE p.slug = 'crunchy-express'), false)
    -- 1151: eatery_partners.banner_path. Nullable text, NO default, no column-level ACL (the table-level SELECT covers it), the CHECK is
    --       logo_path_check with the column renamed (compared as renamed text, so no regex decoding; the rendering is PG-18-only until read from
    --       prod), the COMMENT names the bucket, launch_complete_check does NOT mention banner_path (a banner is optional), anon/authenticated
    --       can SELECT and cannot INSERT/UPDATE it. Vacuously true until the ledger records the file.
    UNION ALL SELECT '20261151_eatery_partners_banner_path','eatery_partners.banner_path: text NULL no default, no column ACL, CHECK = logo_path_check renamed, COMMENT names eatery-images, launch_complete_check untouched, clients read-only',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261151_eatery_partners_banner_path.sql')
      OR (COALESCE((SELECT a.atttypid = 'text'::regtype AND NOT a.attnotnull AND a.attacl IS NULL FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'banner_path' AND NOT a.attisdropped), false)
          AND NOT EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                           WHERE d.adrelid = to_regclass('public.eatery_partners') AND a.attname = 'banner_path')
          AND COALESCE((SELECT replace(pg_get_constraintdef(l.oid), 'logo_path', 'banner_path') = pg_get_constraintdef(b.oid) AND b.convalidated
                          FROM pg_constraint b, pg_constraint l
                         WHERE b.conrelid = to_regclass('public.eatery_partners') AND b.conname = 'eatery_partners_banner_path_check'
                           AND l.conrelid = to_regclass('public.eatery_partners') AND l.conname = 'eatery_partners_logo_path_check'), false)
          AND COALESCE((SELECT col_description(to_regclass('public.eatery_partners'), a.attnum) LIKE '%eatery-images%'
                                AND col_description(to_regclass('public.eatery_partners'), a.attnum) LIKE '%NULL = no banner%'
                          FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'banner_path'), false)
          AND COALESCE((SELECT pg_get_constraintdef(c.oid) NOT LIKE '%banner_path%' FROM pg_constraint c
                         WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_launch_complete_check'), false)
          AND COALESCE(has_column_privilege('anon', to_regclass('public.eatery_partners'), 'banner_path', 'SELECT')
                   AND has_column_privilege('authenticated', to_regclass('public.eatery_partners'), 'banner_path', 'SELECT')
                   AND NOT has_column_privilege('anon', to_regclass('public.eatery_partners'), 'banner_path', 'INSERT,UPDATE,REFERENCES')
                   AND NOT has_column_privilege('authenticated', to_regclass('public.eatery_partners'), 'banner_path', 'INSERT,UPDATE,REFERENCES'), false))
    -- 1150: free options. The price CHECK now allows 0 (rendering `price >= (0)::numeric` is from the PGlite harness = PG 18; confirm
    --       against prod output before trusting a red), the table comment names the new rule, bidda-badadez has exactly its 10
    --       options (4 free extras price 0 / max_qty 1, 6 removals price NULL) and no description keeps the Eklenebilir suffix.
    --       Activation and logo/photo later do not touch it. 1134's token no longer asserts `price > 0`.
    UNION ALL SELECT '20261150_bidda_badadez_free_options','eatery_item_options price CHECK allows 0 (price >= (0)::numeric, PG-18 rendering), table comment says price 0 = free, bidda-badadez: exactly 10 options (4 extras price 0 / max_qty 1, 6 removals), no Eklenebilir description, once 1150 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261150_bidda_badadez_free_options.sql')
      OR (COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%price >= (0)::numeric%' AND pg_get_constraintdef(c.oid) LIKE '%price IS NULL%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.conname = 'eatery_item_options_price_check'), false)
          AND COALESCE(obj_description(to_regclass('public.eatery_item_options'), 'pg_class') LIKE '%price 0 = free%'
                       AND obj_description(to_regclass('public.eatery_item_options'), 'pg_class') LIKE '%20261134, price rule 20261150.', false)
          AND COALESCE((SELECT count(*) = 10
                               AND count(*) FILTER (WHERE o.kind = 'extra' AND o.price = 0 AND o.max_qty = 1) = 4
                               AND count(*) FILTER (WHERE o.kind = 'remove' AND o.price IS NULL AND o.max_qty = 1) = 6
                          FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id
                          JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = 'bidda-badadez'), false)
          AND NOT EXISTS(SELECT 1 FROM public.eatery_menu_items i JOIN public.eatery_partners p ON p.id = i.partner_id
                          WHERE p.slug = 'bidda-badadez' AND i.description LIKE '%Eklenebilir%'))
    -- 1149: the owner's menu replaced 1145's. Asserts only what the file fixed for good: phone ordering, a partner pin (never
    --       Google), the 7 named dishes present and the 3 removed ones gone. Logo, photos, prices, hours and is_active change later.
    UNION ALL SELECT '20261149_bidda_badadez_owner_data','bidda-badadez: phone, pin source partner, the owner''s 7 dishes, no Katmer / Hellim Böreği / Kıyma Böreği, once 1149 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261149_bidda_badadez_owner_data.sql')
      OR COALESCE((SELECT to_jsonb(p)->>'order_method' = 'phone' AND p.geocode_source = 'partner' AND p.lat IS NOT NULL AND p.lng IS NOT NULL
                          AND (SELECT count(DISTINCT i.name) FROM public.eatery_menu_items i WHERE i.partner_id = p.id
                                 AND i.name IN ('Bidda Badadez Sade','Bidda Badadez Hellim','Bidda Badadez Şiş Köfte','Bidda Badadez Tavuk Köfte',
                                                'Bidda Badadez Special','Sac Gatmeri Gaymak Yağlı','Sac Gatmeri Zeytinyağlı')) = 7
                          AND NOT EXISTS(SELECT 1 FROM public.eatery_menu_items i WHERE i.partner_id = p.id
                                 AND i.name IN ('Katmer','Hellim Böreği','Kıyma Böreği','Bidda Badadez Hellimli'))
                     FROM public.eatery_partners p WHERE p.slug = 'bidda-badadez'), false)
    -- 1145: to_jsonb, so it never names order_method (never an error before 1144). Prices, pin, logo and is_active are
    --       expected to change later, so the token asserts only what the file fixed for good.
    UNION ALL SELECT '20261145_bidda_badadez_data','bidda-badadez exists with order_method phone and its 8 named dishes, once 1145 is applied (until 1149 replaces the menu)',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261145_bidda_badadez_data.sql')
      OR EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261149_bidda_badadez_owner_data.sql')
      OR COALESCE((SELECT to_jsonb(p)->>'order_method' = 'phone'
                          AND (SELECT count(DISTINCT i.name) FROM public.eatery_menu_items i WHERE i.partner_id = p.id
                                 AND i.name IN ('Bidda Badadez Sade','Bidda Badadez Hellimli','Bidda Badadez Şiş Köfte','Bidda Badadez Tavuk Köfte',
                                                'Bidda Badadez Special','Katmer','Hellim Böreği','Kıyma Böreği')) = 8
                     FROM public.eatery_partners p WHERE p.slug = 'bidda-badadez'), false)
    -- 1128 deletes rows once; the deletion is not observable afterwards (real orders replace the tests), so the token only
    -- proves the table it acted on still exists. The proof was the in-file asserts (counts printed in the apply log).
    UNION ALL SELECT '20261128_eatery_orders_test_cleanup','eatery_orders exists once 1128 is applied (one-time test-order delete; asserted in-file, not re-checkable)',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261128_eatery_orders_test_cleanup.sql')
      OR to_regclass('public.eatery_orders') IS NOT NULL
    -- 1130 deleted Berke's two live-check orders (fingerprints = first 6 hex of md5(id)); observable for good: no Crunchy
    -- order in that 14-minute window may carry either fingerprint (eatery_orders exists since 1125, applied).
    UNION ALL SELECT '20261130_crunchy_livecheck_orders_cleanup','no Crunchy order 2026-10-22 13:22–13:36 UTC with fp 113d9d/bda529, once 1130 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261130_crunchy_livecheck_orders_cleanup.sql')
      OR NOT EXISTS(SELECT 1 FROM public.eatery_orders o JOIN public.eatery_partners p ON p.id = o.partner_id
                    WHERE p.slug = 'crunchy-express' AND o.created_at >= timestamptz '2026-10-22 13:22:00+00'
                      AND o.created_at < timestamptz '2026-10-22 13:36:00+00' AND left(md5(o.id::text), 6) IN ('113d9d', 'bda529'))
    -- 1131 deleted Berke's two evening test orders (fp 508028 @14:45 UTC, 9397de @16:15 UTC); observable for good.
    UNION ALL SELECT '20261131_crunchy_livecheck_orders_cleanup_2','no Crunchy order with fp 508028 (14:44:40–14:45:40 UTC) or 9397de (16:15–16:16 UTC) on 2026-10-22, once 1131 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261131_crunchy_livecheck_orders_cleanup_2.sql')
      OR NOT EXISTS(SELECT 1 FROM public.eatery_orders o JOIN public.eatery_partners p ON p.id = o.partner_id
                    WHERE p.slug = 'crunchy-express'
                      AND ((left(md5(o.id::text), 6) = '508028' AND o.created_at >= timestamptz '2026-10-22 14:44:40+00' AND o.created_at < timestamptz '2026-10-22 14:45:40+00')
                        OR (left(md5(o.id::text), 6) = '9397de' AND o.created_at >= timestamptz '2026-10-22 16:15:00+00' AND o.created_at < timestamptz '2026-10-22 16:16:00+00')))
    -- ── 1157: order_method 'website', eatery_partners.brand_color, contact_events.item_id + 'order_website'. Vacuously true until
    --    the ledger records the file; then it OWNS the order_method set and the action set (the 1144 / 1123 counts supersede).
    UNION ALL SELECT '20261157_eatery_order_website','order_method CHECK is exactly {phone,website,whatsapp} and validated; create_eatery_order still refuses every method but whatsapp, once 1157 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql')
      OR (COALESCE((SELECT c.convalidated AND (SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) FROM regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m)
                                              IS NOT DISTINCT FROM ARRAY['phone','website','whatsapp']
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_order_method_check'), false)
          AND COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%IF v_partner.order_method IS DISTINCT FROM ''whatsapp'' THEN%', false))
    UNION ALL SELECT '20261157_eatery_order_website','contact_events action vocabulary is exactly the 13-action set (incl. order_website), once 1157 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql')
      OR (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
            FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
           WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_action_check')
         IS NOT DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu',
                                    'order_website','order_whatsapp','route_complete','website','whatsapp']
      -- 20261255 added page_view, request_whatsapp, qr_scan: one count, one owner, the 20261255_rental_firms token owns the 16-action set once the ledger records it.
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261255_rental_firms.sql')
    UNION ALL SELECT '20261157_eatery_order_website','brand_color: text NULL, no default, CHECK lower-case #rrggbb, clients read-only; item_id: bigint NULL, eatery-only CHECK, INSERT for anon + authenticated, no FK, once 1157 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql')
      OR (COALESCE((SELECT a.atttypid = 'text'::regtype AND NOT a.attnotnull FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'brand_color' AND NOT a.attisdropped), false)
          AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%#[0-9a-f]{6}$%' AND pg_get_constraintdef(c.oid) NOT LIKE '%~*%' AND c.convalidated
                          FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_brand_color_check'), false)
          AND COALESCE(has_column_privilege('anon', to_regclass('public.eatery_partners'), 'brand_color', 'SELECT')
                   AND NOT has_column_privilege('anon', to_regclass('public.eatery_partners'), 'brand_color', 'INSERT,UPDATE,REFERENCES')
                   AND NOT has_column_privilege('authenticated', to_regclass('public.eatery_partners'), 'brand_color', 'INSERT,UPDATE,REFERENCES'), false)
          AND COALESCE((SELECT a.atttypid = 'bigint'::regtype AND NOT a.attnotnull FROM pg_attribute a
                         WHERE a.attrelid = to_regclass('public.contact_events') AND a.attname = 'item_id' AND NOT a.attisdropped), false)
          AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%''eatery''::text%' AND pg_get_constraintdef(c.oid) LIKE '%item_id > 0%' AND c.convalidated
                          FROM pg_constraint c WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_item_id_check'), false)
          AND COALESCE(has_column_privilege('anon', to_regclass('public.contact_events'), 'item_id', 'INSERT')
                   AND has_column_privilege('authenticated', to_regclass('public.contact_events'), 'item_id', 'INSERT'), false))
    UNION ALL SELECT '20261157_eatery_order_website','eatery_menu_items.adult_only: boolean NOT NULL DEFAULT false, clients read-only, 18+ items only at website partners, once 1157 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql')
      OR (COALESCE((SELECT a.atttypid = 'boolean'::regtype AND a.attnotnull FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.eatery_menu_items') AND a.attname = 'adult_only' AND NOT a.attisdropped), false)
          AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) = 'false' FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                         WHERE d.adrelid = to_regclass('public.eatery_menu_items') AND a.attname = 'adult_only'), false)
          AND COALESCE(has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'adult_only', 'SELECT')
                   AND NOT has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'adult_only', 'INSERT,UPDATE,REFERENCES')
                   AND NOT has_column_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'adult_only', 'INSERT,UPDATE,REFERENCES'), false)
          AND NOT EXISTS (SELECT 1 FROM public.eatery_menu_items i JOIN public.eatery_partners p ON p.id = i.partner_id
                           WHERE (to_jsonb(i)->>'adult_only')::boolean AND to_jsonb(p)->>'order_method' IS DISTINCT FROM 'website'))
    UNION ALL SELECT '20261159_eatery_menu_items_partner_item_id','partner_item_id: text NULL, URL-safe CHECK, partial UNIQUE (partner_id, partner_item_id), clients read-only, once 1159 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261159_eatery_menu_items_partner_item_id.sql')
      OR (COALESCE((SELECT a.atttypid = 'text'::regtype AND NOT a.attnotnull FROM pg_attribute a
                     WHERE a.attrelid = to_regclass('public.eatery_menu_items') AND a.attname = 'partner_item_id' AND NOT a.attisdropped), false)
          AND COALESCE((SELECT c.convalidated AND pg_get_constraintdef(c.oid) LIKE '%A-Za-z0-9_-%' FROM pg_constraint c
                         WHERE c.conrelid = to_regclass('public.eatery_menu_items') AND c.conname = 'eatery_menu_items_partner_item_id_check'), false)
          AND COALESCE((SELECT x.indisunique AND x.indpred IS NOT NULL FROM pg_index x
                         WHERE x.indexrelid = to_regclass('public.eatery_menu_items_partner_item_id_uniq')), false)
          AND COALESCE(has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'partner_item_id', 'SELECT')
                   AND NOT has_column_privilege('anon', to_regclass('public.eatery_menu_items'), 'partner_item_id', 'INSERT,UPDATE,REFERENCES')
                   AND NOT has_column_privilege('authenticated', to_regclass('public.eatery_menu_items'), 'partner_item_id', 'INSERT,UPDATE,REFERENCES'), false))
    -- ── 1161: reads auth.users for the admin screen, so an ungated or anon-callable copy would publish user totals to anyone.
    UNION ALL SELECT '20261161_admin_user_counts','admin_user_counts: DEFINER, search_path pinned, is_admin gated, no anon or PUBLIC EXECUTE, authenticated EXECUTE, once 1161 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261161_admin_user_counts.sql')
      OR COALESCE((SELECT p.prosecdef AND p.proconfig::text ILIKE '%search_path=public%'
                          AND pg_get_functiondef(p.oid) LIKE '%IF NOT is_admin() THEN%'
                          AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND r.rolname = 'authenticated')
                          AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname = 'anon'))
                     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public' AND p.proname = 'admin_user_counts'), false)
    UNION ALL SELECT '20261160_pasatiempo_owner_data','pasatiempo: address set, pin source partner, every item carries a partner_item_id, once 1160 is applied',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261160_pasatiempo_owner_data.sql')
      OR COALESCE((SELECT p.address IS NOT NULL AND p.geocode_source = 'partner'
                          AND NOT EXISTS (SELECT 1 FROM public.eatery_menu_items i WHERE i.partner_id = p.id AND to_jsonb(i)->>'partner_item_id' IS NULL)
                     FROM public.eatery_partners p WHERE p.slug = 'pasatiempo'), false)
    -- ── 1158: Pasatiempo seed. Asserts only what the file fixed for good: website ordering, a partner pin (never Google), the brand
    --    colour, at least one menu item and no item options (no basket). Address, logo, photos, hours, menu and is_active change later.
    UNION ALL SELECT '20261158_pasatiempo_data','pasatiempo: order_method website, pin source partner, brand_color #994b17, >= 1 menu item, 0 item options, once 1158 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261158_pasatiempo_data.sql')
      OR COALESCE((SELECT to_jsonb(p)->>'order_method' = 'website' AND p.geocode_source = 'partner' AND p.lat IS NOT NULL
                          AND to_jsonb(p)->>'brand_color' = '#994b17'
                          AND EXISTS(SELECT 1 FROM public.eatery_menu_items i WHERE i.partner_id = p.id)
                          AND NOT EXISTS(SELECT 1 FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id WHERE i.partner_id = p.id)
                     FROM public.eatery_partners p WHERE p.slug = 'pasatiempo'), false)
    -- ── 1144: eatery_partners.order_method + create_eatery_order refuses phone partners. Same discipline as the blocks below:
    --    only to_regclass / to_regprocedure / catalogs, COALESCE around every subquery, red until applied, never an error.
    --    It sits OUTSIDE every other migration's slice on purpose (the 1134 / 1132 / 1125 / 1135-1137 probes cut their own).
    --    One count, one owner: the create COMMENT now ends `20261144.`, so the 1134 token no longer asserts its `20261134.` suffix.
    UNION ALL SELECT '20261144_eatery_order_method','eatery_partners.order_method: text NOT NULL, NO default (every seed states its method); the CHECK allows exactly whatsapp + phone and is validated; no column-level ACL',
      COALESCE((SELECT a.atttypid = 'text'::regtype AND a.attnotnull FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'order_method' AND NOT a.attisdropped), false)
      AND NOT EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                       WHERE d.adrelid = to_regclass('public.eatery_partners') AND a.attname = 'order_method')
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%order_method%') = 1
      AND COALESCE((SELECT c.convalidated AND pg_get_constraintdef(c.oid) LIKE '%whatsapp%' AND pg_get_constraintdef(c.oid) LIKE '%phone%'
                           AND ((SELECT count(DISTINCT m[1]) FROM regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m) = 2
                                OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261157_eatery_order_website.sql')) -- EATERY-ORDER-WEBSITE:supersede (the 1157 token owns the set once applied)
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_partners') AND c.conname = 'eatery_partners_order_method_check'), false)
      AND COALESCE((SELECT NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname = 'order_method' AND a.attacl IS NOT NULL)), false)
    UNION ALL SELECT '20261144_eatery_order_method','create_eatery_order body: p.order_method selected, unconditional order_not_supported refusal (no previewer clause) AFTER partner_unavailable and BEFORE the adult_only / order_requires_account checks; the 1134 options + 1132 test shapes survive; COMMENT ends 20261144.',
      COALESCE((pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%p.adult_only, p.order_method INTO v_partner%' OR pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%p.adult_only, p.order_method, p.opening_hours, p.closed_on INTO v_partner%')
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%IF v_partner.order_method IS DISTINCT FROM ''whatsapp'' THEN%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%MESSAGE = ''order_not_supported''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) NOT LIKE '%order_method IS DISTINCT FROM ''whatsapp'' AND%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) NOT LIKE '%order_method IS DISTINCT FROM ''whatsapp'' OR%'
           AND position('MESSAGE = ''partner_unavailable''' IN pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))))
               < position('IF v_partner.order_method IS DISTINCT FROM ''whatsapp'' THEN' IN pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))))
           AND position('IF v_partner.order_method IS DISTINCT FROM ''whatsapp'' THEN' IN pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))))
               < position('MESSAGE = ''order_requires_account''' IN pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))))
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%JOIN public.eatery_item_options io%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%v_test := public.is_previewer() OR public.is_order_tester(v_uid);%', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_eatery_order') = 1
      AND COALESCE(obj_description(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)')), 'pg_proc') LIKE '%order_not_supported%', false) -- 20261193:supersede (the create COMMENT's `20261144.` suffix half moved to the 20261193 token)
    -- 1135 Crunchy per-dish options (data). ONLY its own half is left: the file is in the ledger. The counts it once asserted
    --     (73 removals, 34 hidden extras) moved to 1136 below (one count, one owner). Never an error, red until applied.
    UNION ALL SELECT '20261135_crunchy_express_item_options','20261135 (Crunchy per-dish options, first load) is in the ledger; the row counts live in the 20261136 token',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261135_crunchy_express_item_options.sql')
    -- 1136 Crunchy options, the owner's answers (data). ONLY its own half is left: the file is in the ledger. The counts it once
    --     asserted (77 removals / 19 extras, the extras' triples) moved to 1137 below (one count, one owner).
    UNION ALL SELECT '20261136_crunchy_express_options_owner_answers','20261136 (Crunchy options, the owner''s answers) is in the ledger; the row counts live in the 20261137 token',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261136_crunchy_express_options_owner_answers.sql')
    -- 1137 Big Pork's priced extra is pork bacon (data). ONLY its own half is left: the file is in the ledger. The counts it once
    --     asserted moved to 1226 below (one count, one owner).
    UNION ALL SELECT '20261137_crunchy_express_bigpork_pork_bacon','20261137 (Big Pork''s priced extra is pork bacon) is in the ledger; the row counts live in the 20261226 token',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261137_crunchy_express_bigpork_pork_bacon.sql')
    -- 1226 Crunchy hot dogs' free sausage choice + 2 descriptions (data). Owns the Crunchy option counts since 1137. Red until applied,
    --     never an error: query_to_xml runs the counts at run time, behind to_regclass. Rows: 77 removals on 19 dishes; 19 priced
    --     extras on 9 dishes, every one of five (message, price, max_qty) triples (a later price change turns this red: that
    --     migration retires this token), 4 dana bacon, exactly 1 domuz bacon and it is on Big Pork, no refused or hidden extra;
    --     exactly 6 free extras, the two sausage rows on each of the 3 hot dogs and nothing else on them; the Cypriot and Bacon
    --     Wrapped descriptions.
    UNION ALL SELECT '20261226_crunchy_express_hotdog_sausage_extras','crunchy-express has 77 removal options on 19 dishes, 19 priced extras on 9 dishes (köfte 250 x2, dana bacon 90 on 4 dishes, domuz bacon 90 on Big Pork Smash Burger only, hellim 85, eritilmiş peynir sos 110; 0 hidden; no tenders / burger peyniri / cheddar / jalapeño extra) and 6 free extras (Sosis: Domuz / Sosis: Normal on each of the 3 hot dogs, nothing else on them), Cypriot + Bacon Wrapped descriptions complete, once 1226 is applied',
      EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261226_crunchy_express_hotdog_sausage_extras.sql')
      AND COALESCE(CASE WHEN to_regclass('public.eatery_item_options') IS NULL THEN false ELSE
        (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''remove''', false, true, '')))[1]::text = '77'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(DISTINCT i.id) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''remove''', false, true, '')))[1]::text = '19'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price > 0', false, true, '')))[1]::text = '19'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(DISTINCT i.id) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price > 0', false, true, '')))[1]::text = '9'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price > 0 AND o.is_available AND (o.message_tr, o.price, o.max_qty) IN ((''köfte'', 250, 2), (''dana bacon'', 90, 1), (''domuz bacon'', 90, 1), (''hellim'', 85, 1), (''eritilmiş peynir sos'', 110, 1))', false, true, '')))[1]::text = '19'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.message_tr = ''dana bacon''', false, true, '')))[1]::text = '4'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.message_tr = ''domuz bacon'' AND i.name = ''Big Pork Smash Burger''', false, true, '')))[1]::text = '1'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.message_tr = ''domuz bacon''', false, true, '')))[1]::text = '1'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND (o.price IS NULL OR o.message_tr IN (''tavuk tenders'', ''burger peyniri'', ''cheddar'', ''jalapeño''))', false, true, '')))[1]::text = '0'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price = 0', false, true, '')))[1]::text = '6'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price = 0 AND o.max_qty = 1 AND o.is_available AND i.name IN (''Hot Dog Bacon Wrapped'', ''Trüf Mayonezli Hot Dog'', ''Barbekü Soslu Hot Dog'') AND ((o.message_tr, o.sort_order, o.label_i18n ->> ''Turkish'') IN ((''sosis tercihi: domuz'', 1, ''Sosis: Domuz''), (''sosis tercihi: normal'', 2, ''Sosis: Normal'')))', false, true, '')))[1]::text = '6'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(DISTINCT i.id) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND o.kind = ''extra'' AND o.price = 0 AND i.name IN (''Hot Dog Bacon Wrapped'', ''Trüf Mayonezli Hot Dog'', ''Barbekü Soslu Hot Dog'')', false, true, '')))[1]::text = '3'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_item_options o JOIN public.eatery_menu_items i ON i.id = o.item_id JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND i.name IN (''Hot Dog Bacon Wrapped'', ''Trüf Mayonezli Hot Dog'', ''Barbekü Soslu Hot Dog'')', false, true, '')))[1]::text = '6'
        AND (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM public.eatery_menu_items i JOIN public.eatery_partners p ON p.id = i.partner_id WHERE p.slug = ''crunchy-express'' AND ((i.name = ''Cypriot Smash Burger'' AND i.description = ''Özel çörek ekmeği arasına; smash burger köftesi, hellim peyniri, soğan, salatalık turşusu, crunchy bikla mayo sosu. Seçeceğiniz sos ile'') OR (i.name = ''Hot Dog Bacon Wrapped'' AND i.description = ''Domuz bacona sarılmış sosis, hardal sos, ketçap, turşu, çiğ soğan, kaşar peyniri, patates kızartması (Domuz eti içerir.)''))', false, true, '')))[1]::text = '2'
        END, false)
    -- ── 1134: per-dish options + create/verify v2. Same discipline as the blocks below: only to_regclass / to_regprocedure /
    --    catalogs and COALESCE around every bool_and / subquery, red until applied, never an error. It sits ABOVE the 1132 and
    --    1125 blocks on purpose: scripts/test-eatery-orders-*.mjs slice those two and expect them green after their own file.
    --    One count, one owner: the create / verify COMMENT halves of the 1132 token moved here (they end `20261134.` now).
    UNION ALL SELECT '20261134_eatery_item_options','eatery_item_options: RLS on, exactly 2 policies, both permissive SELECT TO anon, authenticated without WITH CHECK; _select_active = partner is_active; _select_preview = is_previewer() AND partner NOT is_active',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_item_options')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_item_options') = 2
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_item_options'
              AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND with_check IS NULL
              AND policyname IN ('eatery_item_options_select_active','eatery_item_options_select_preview')) = 2
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_item_options' AND policyname = 'eatery_item_options_select_active'
              AND qual LIKE '%p.is_active%' AND qual NOT LIKE '%NOT p.is_active%' AND qual NOT LIKE '%is_previewer%' AND qual LIKE '%eatery_menu_items%' AND qual LIKE '%eatery_partners%')
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_item_options' AND policyname = 'eatery_item_options_select_preview'
              AND qual LIKE '%is_previewer()%' AND qual LIKE '%NOT p.is_active%' AND qual LIKE '%eatery_menu_items%' AND qual LIKE '%eatery_partners%')
    UNION ALL SELECT '20261134_eatery_item_options','eatery_item_options grants: anon + authenticated SELECT only (table and column level), nothing for PUBLIC, service_role writes',
      COALESCE(has_table_privilege('anon', to_regclass('public.eatery_item_options'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.eatery_item_options'), 'SELECT')
               AND NOT has_table_privilege('anon', to_regclass('public.eatery_item_options'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_item_options'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_any_column_privilege('anon', to_regclass('public.eatery_item_options'), 'INSERT,UPDATE,REFERENCES')
               AND NOT has_any_column_privilege('authenticated', to_regclass('public.eatery_item_options'), 'INSERT,UPDATE,REFERENCES')
               AND has_table_privilege('service_role', to_regclass('public.eatery_item_options'), 'SELECT,INSERT,UPDATE,DELETE'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.eatery_item_options') AND a.grantee = 0)
      AND to_regclass('public.eatery_item_options') IS NOT NULL
    UNION ALL SELECT '20261134_eatery_item_options','eatery_item_options columns: types, NOT NULL, GENERATED ALWAYS identity and the defaults (max_qty 1, sort_order 0, is_available true)',
      COALESCE((SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
                       || CASE WHEN a.attidentity = 'a' THEN ' IDENTITY' ELSE '' END, ', ' ORDER BY a.attnum)
                  FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_item_options') AND a.attnum > 0 AND NOT a.attisdropped)
               = 'id bigint NOT NULL IDENTITY, item_id bigint NOT NULL, kind text NOT NULL, label_i18n jsonb NOT NULL, message_tr text NOT NULL, price numeric(8,2), max_qty smallint NOT NULL, sort_order integer NOT NULL, is_available boolean NOT NULL', false)
      AND COALESCE((SELECT string_agg(a.attname || '=' || pg_get_expr(d.adbin, d.adrelid), ', ' ORDER BY a.attname)
                  FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = to_regclass('public.eatery_item_options'))
               = 'is_available=true, max_qty=1, sort_order=0', false)
    UNION ALL SELECT '20261134_eatery_item_options','eatery_item_options constraints: exactly 9 (primary, foreign, unique, check; NOT NULL entries of PG 18 aside); one FK to eatery_menu_items ON DELETE CASCADE; CHECKs say kind remove/extra, label helper, a removal has no price and max_qty 1 (the price rule moved to the 20261150 token: one count, one owner); index on (item_id)',
      (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.contype IN ('p','f','u','c')) = 9
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.contype = 'f'
              AND c.confrelid = to_regclass('public.eatery_menu_items') AND c.confdeltype = 'c') = 1
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%eatery_option_label_valid(label_i18n)%' FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.conname = 'eatery_item_options_label_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%remove%' AND pg_get_constraintdef(c.oid) LIKE '%extra%' FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.conname = 'eatery_item_options_kind_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%price IS NULL%' AND pg_get_constraintdef(c.oid) LIKE '%max_qty = 1%' FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_item_options') AND c.conname = 'eatery_item_options_remove_shape_check'), false)
      AND (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'eatery_item_options' AND indexname = 'eatery_item_options_item_idx' AND indexdef LIKE '%(item_id)%') = 1
    UNION ALL SELECT '20261134_eatery_item_options','eatery_option_label_valid(jsonb): IMMUTABLE, owner postgres, search_path empty, NO EXECUTE for anon/authenticated/PUBLIC, service_role keeps it; body is the nine-name check',
      COALESCE((SELECT p.provolatile = 'i' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_option_label_valid(jsonb)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                       WHERE p.oid = to_regprocedure('public.eatery_option_label_valid(jsonb)') AND a.privilege_type = 'EXECUTE'
                         AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated')))
      AND COALESCE(has_function_privilege('service_role', to_regprocedure('public.eatery_option_label_valid(jsonb)'), 'EXECUTE'), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_option_label_valid(jsonb)')) LIKE '%''English'',''Turkish'',''Arabic'',''Russian'',''Greek'',''French'',''Spanish'',''German'',''Persian''%'
               AND pg_get_functiondef(to_regprocedure('public.eatery_option_label_valid(jsonb)')) LIKE '%jsonb_path_exists%', false)
    UNION ALL SELECT '20261134_eatery_item_options','create_eatery_order body v2: options joined on THIS line''s dish (io.item_id = m.id and = r.item_id), is_available, extras need a price, option_unavailable, qty > max_qty, still 3 arguments, never reads a client price',
      COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%JOIN public.eatery_item_options io%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%io.item_id = m.id%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%io.item_id = r.item_id%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%io.is_available%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%io.kind = ''remove'' OR io.price IS NOT NULL%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%MESSAGE = ''option_unavailable''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%r.qty > io.max_qty%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%JOIN public.eatery_menu_items m%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) NOT LIKE '%p_items -> %', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_eatery_order') = 1
    UNION ALL SELECT '20261134_eatery_item_options','verify_eatery_order body returns a per-line detail (and still no created_by / client_id / option id)',
      COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) LIKE '%''detail'', l -> ''detail''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''created_by''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''client_id''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%option_id%', false)
    UNION ALL SELECT '20261134_eatery_item_options','COMMENTs: create (lists option_unavailable, keeps the NOT test orders sentence; its 20261134. suffix is owned by the 20261144 token) / verify (lines carry detail) / the table / the helper carry the 20261134 text',
      COALESCE(obj_description(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)')), 'pg_proc') LIKE '%option_unavailable%'
           AND obj_description(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)')), 'pg_proc') LIKE '%NOT test orders%', false) -- 20261144:supersede (the create COMMENT's `20261134.` suffix half moved to the 20261144 token: one count, one owner)
      AND COALESCE(obj_description(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)')), 'pg_proc') LIKE '%detail%', false) -- 20261193:supersede (the verify COMMENT's `20261134.` suffix half moved to the 20261193 token)
      AND COALESCE(obj_description(to_regclass('public.eatery_item_options'), 'pg_class') LIKE '%20261134%', false) -- 20261150:supersede (1150 rewrote the table COMMENT to end `20261134, price rule 20261150.`; the 1150 token owns the ending)
      AND COALESCE(obj_description(to_regprocedure('public.eatery_option_label_valid(jsonb)'), 'pg_proc') LIKE '%20261134.', false)
    -- ── 1132: server-marked TEST orders. Same discipline as the 1125 block: only to_regclass / to_regprocedure / catalogs,
    --    red until applied, never an error. (1125's body token lost its `created_as_guest AND created_at` half: 1132 owns it.)
    UNION ALL SELECT '20261132_eatery_orders_is_test','eatery_orders.is_test: boolean NOT NULL DEFAULT false (existing rows were set false by the in-file proof)',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_orders' AND column_name='is_test'
          AND data_type='boolean' AND is_nullable='NO' AND column_default='false') = 1
    UNION ALL SELECT '20261132_eatery_orders_is_test','order_testers: RLS on, 0 policies, no anon/authenticated privilege (table or column), no FK, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.order_testers')), false)
      AND to_regclass('public.order_testers') IS NOT NULL
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'order_testers') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.order_testers'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.order_testers'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_any_column_privilege('anon', to_regclass('public.order_testers'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND NOT has_any_column_privilege('authenticated', to_regclass('public.order_testers'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND has_table_privilege('service_role', to_regclass('public.order_testers'), 'SELECT,INSERT,UPDATE,DELETE'), false)
      AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.order_testers') AND c.contype = 'f') = 0
      AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.order_testers') AND a.attnum > 0 AND NOT a.attisdropped) = 3
      AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.order_testers') AND a.attname = 'user_id' AND NOT a.attisdropped) = 0
    UNION ALL SELECT '20261132_eatery_orders_is_test','is_order_tester(uuid): STABLE SECURITY DEFINER, search_path empty, owner postgres, NO EXECUTE for anon/authenticated/PUBLIC, refuses anonymous sessions, looks up the sha256 fingerprint (never the raw uid)',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND p.proconfig @> ARRAY['search_path=""'] AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_order_tester(uuid)')), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                       WHERE p.oid = to_regprocedure('public.is_order_tester(uuid)') AND a.privilege_type = 'EXECUTE'
                         AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated')))
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.is_order_tester(uuid)')) LIKE '%NOT public.is_anonymous_session()%'
               AND pg_get_functiondef(to_regprocedure('public.is_order_tester(uuid)')) LIKE '%t.uid_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(p_uid::text, ''UTF8'')), ''hex'')%'
               AND pg_get_functiondef(to_regprocedure('public.is_order_tester(uuid)')) NOT LIKE '%= p_uid%', false)
    UNION ALL SELECT '20261132_eatery_orders_is_test','create_eatery_order body: is_test derived server-side (previewer OR tester), partner cap excludes tests, per-user count counts ALL, INSERT stores is_test; still 3 arguments, none named *test*',
      COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%v_test := public.is_previewer() OR public.is_order_tester(v_uid);%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%created_as_guest AND NOT is_test AND created_at > now()%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%WHERE created_by = v_uid AND created_at > now() - interval ''1 hour'';%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) NOT LIKE '%created_by = v_uid AND NOT is_test%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%client_id, created_as_guest, is_test%' -- 20261193:supersede (prefix only: the INSERT also stores fulfilment since 20261193; the 20261193 token owns the full shape)
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%p_client_id, v_guest, v_test%', false)
      AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_eatery_order') = 1
    UNION ALL SELECT '20261132_eatery_orders_is_test','verify_eatery_order body returns the is_test key (and still no created_by / client_id)',
      COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) LIKE '%''is_test'',                v_o.is_test%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''created_by''%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''client_id''%', false)
    UNION ALL SELECT '20261132_eatery_orders_is_test','COMMENTs: is_order_tester / order_testers / eatery_orders.is_test carry the 20261132 text (the create / verify COMMENTs belong to 20261134 now)',
      COALESCE(obj_description(to_regprocedure('public.is_order_tester(uuid)'), 'pg_proc') LIKE '%20261132.', false)
      AND COALESCE(obj_description(to_regclass('public.order_testers'), 'pg_class') LIKE '%20261132.', false)
      AND COALESCE(col_description(to_regclass('public.eatery_orders'), (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_orders') AND a.attname = 'is_test' AND NOT a.attisdropped)) LIKE '%20261132.', false)
    -- 1133: Berke's two tester rows. Located by the SHA-256 of the lower-cased e-mail (no id or e-mail in this public file).
    -- order_testers exists only after 1132, so it is read through query_to_xml (SQL text, run only when called) behind a
    -- to_regclass CASE: before 1132/1133 this plans and reads false/true without ever naming a missing table.
    UNION ALL SELECT '20261133_order_testers_berke','order_testers holds the fingerprints of both Berke accounts, once 1133 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261133_order_testers_berke.sql')
      OR CASE WHEN to_regclass('public.order_testers') IS NULL THEN false ELSE
           (xpath('/row/n/text()', query_to_xml($q$
              SELECT count(*) AS n FROM auth.users u
               WHERE encode(pg_catalog.sha256(pg_catalog.convert_to(lower(u.email), 'UTF8')), 'hex') IN
                     ('e5c89d1732071519678ad760eee802f4eeb2e214aaed8e24e7aa7b956d0e0d0a', 'c5f67310246afe9b8deb939625d530743650b4412bcbf3ba5e852956130a025c')
                 AND EXISTS (SELECT 1 FROM public.order_testers t
                              WHERE t.uid_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(u.id::text, 'UTF8')), 'hex'))
            $q$, false, true, '')))[1]::text::int = 2
         END
    -- ── 1125: WhatsApp order proof. Every token reaches objects through to_regclass / to_regprocedure / catalogs
    --    (never a bare name, never a named column of a table that may not exist yet): red until applied, never an error.
    UNION ALL SELECT '20261125_eatery_orders','eatery_orders: RLS on, 0 policies, no anon/authenticated privilege (table or column), service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.eatery_orders')), false)
      AND to_regclass('public.eatery_orders') IS NOT NULL
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_orders') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.eatery_orders'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.eatery_orders'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_any_column_privilege('anon', to_regclass('public.eatery_orders'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND NOT has_any_column_privilege('authenticated', to_regclass('public.eatery_orders'), 'SELECT,INSERT,UPDATE,REFERENCES')
               AND has_table_privilege('service_role', to_regclass('public.eatery_orders'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    UNION ALL SELECT '20261125_eatery_orders','eatery_orders: exactly one FK (partner_id, ON DELETE CASCADE) and NONE on created_by; code/currency/lines CHECK vocabularies; expires default 2 h',
      COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (partner_id) REFERENCES eatery_partners(id) ON DELETE CASCADE%')
                  FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.contype = 'f'), false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%{8}%' AND pg_get_constraintdef(c.oid) LIKE '%23456789ABCDEFGHJKLMNPQRSTUVWXYZ%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_code_check'), false)
      AND COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
                      FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([A-Z]+)''::text', 'g') AS m
                     WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_currency_check')
                   IS NOT DISTINCT FROM ARRAY['EUR','GBP','TRY'], false)
      AND COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%jsonb_typeof(lines)%' AND pg_get_constraintdef(c.oid) LIKE '%<= 50%'
                      FROM pg_constraint c WHERE c.conrelid = to_regclass('public.eatery_orders') AND c.conname = 'eatery_orders_lines_check'), false)
      AND COALESCE((SELECT pg_get_expr(d.adbin, d.adrelid) LIKE '%02:00:00%'
                      FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
                     WHERE d.adrelid = to_regclass('public.eatery_orders') AND a.attname = 'expires_at'), false)
    UNION ALL SELECT '20261125_eatery_orders','create_eatery_order(uuid,jsonb,text,text): SECURITY DEFINER, search_path pinned, EXECUTE for authenticated only (not anon, not PUBLIC)',
      COALESCE((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))), false)
      AND COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END)
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)')) AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') = 'authenticated', false)
    UNION ALL SELECT '20261125_eatery_orders','verify_eatery_order(text,text): SECURITY DEFINER, search_path pinned, EXECUTE for anon + authenticated only; returns no created_by / client_id key',
      COALESCE((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))), false)
      AND COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END)
                      FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)')) AND a.privilege_type = 'EXECUTE'
                       AND a.grantee <> p.proowner AND r.rolname IS DISTINCT FROM 'service_role') = 'anon,authenticated', false)
      AND COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) LIKE '%''view_count_before''%'
               AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''created_by''%'
               AND pg_get_functiondef(COALESCE(to_regprocedure('public.verify_eatery_order(text,text)'), to_regprocedure('public.verify_eatery_order(text)'))) NOT LIKE '%''client_id''%', false)
    UNION ALL SELECT '20261125_eatery_orders','eatery_order_age_gate(date,date): IMMUTABLE, pinned, NO EXECUTE for anon/authenticated/PUBLIC; decides no_dob / under_18 / adult',
      COALESCE((SELECT p.provolatile = 'i' AND p.proconfig @> ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.eatery_order_age_gate(date,date)')), false)
      AND COALESCE(NOT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                     WHERE p.oid = to_regprocedure('public.eatery_order_age_gate(date,date)') AND a.privilege_type = 'EXECUTE'
                       AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated')))
                   AND (SELECT proacl IS NOT NULL FROM pg_proc WHERE oid = to_regprocedure('public.eatery_order_age_gate(date,date)')), false)
      AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.eatery_order_age_gate(date,date)'), 'EXECUTE')
               AND NOT has_function_privilege('authenticated', to_regprocedure('public.eatery_order_age_gate(date,date)'), 'EXECUTE'), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.eatery_order_age_gate(date,date)')) LIKE '%''no_dob''%'
               AND pg_get_functiondef(to_regprocedure('public.eatery_order_age_gate(date,date)')) LIKE '%interval ''18 years''%', false)
    UNION ALL SELECT '20261125_eatery_orders','create_eatery_order body: prices from eatery_menu_items (never p_items price), 5/user + 60/partner (guest-session orders only) per hour, is_previewer gate, adult_only 18+ gate, account gate',
      COALESCE(pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%JOIN public.eatery_menu_items m%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%m.price IS NOT NULL%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%v_user_n >= 5%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%v_guest AND v_part_n >= 60%'
           -- RETIRED half (1132 owns the partner-count shape `created_as_guest AND NOT is_test AND created_at > now()`; see its body token)
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%v_partner.adult_only%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%eatery_order_age_gate(v_dob%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%MESSAGE = ''adult_only''%'
           -- RETIRED half: the age gate's time zone (Europe/Istanbul until 20261198, Europe/Nicosia since; the 1198 token owns it).
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%public.is_previewer()%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) LIKE '%public.is_anonymous_session()%'
           AND pg_get_functiondef(COALESCE(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'), to_regprocedure('public.create_eatery_order(uuid,jsonb,text)'))) NOT LIKE '%p_items -> %price%', false)
    UNION ALL SELECT '20261125_eatery_orders','eatery_partners.order_requires_account: boolean NOT NULL DEFAULT false, no partner has it on, no column-level ACL',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='eatery_partners' AND column_name='order_requires_account'
          AND data_type='boolean' AND is_nullable='NO' AND column_default='false') = 1
      AND COALESCE((SELECT NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners')
                                          AND a.attname = 'order_requires_account' AND a.attacl IS NOT NULL)), false)
      AND COALESCE((SELECT NOT bool_or(coalesce((to_jsonb(p) ->> 'order_requires_account')::boolean, false)) FROM public.eatery_partners p), true)
    -- 20261178: registered ahead of the apply; red until it runs.
    UNION ALL SELECT '20261178_places_staged_preview','places: status may be staged; places_select_preview_staged is the ONLY policy mentioning staged, a permissive SELECT TO anon+authenticated of staged AND is_previewer(); places_select still opens active',
      COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%staged%' FROM pg_constraint WHERE conrelid = 'public.places'::regclass AND conname = 'places_status_check'), false)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='places' AND policyname='places_select_preview_staged'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[]
        AND qual LIKE '%''staged''%' AND qual LIKE '%is_previewer()%' AND with_check IS NULL)
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='places'
        AND policyname <> 'places_select_preview_staged' AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%staged%')
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='places' AND policyname='places_select' AND qual LIKE '%''active''%')
    UNION ALL SELECT '1119_eatery_preview_read','eatery_partners: eatery_partners_select_preview is authenticated-only, is_previewer() AND inactive (total policy count RETIRED by 20261271)',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_partners' AND policyname='eatery_partners_select_preview'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND (roles::text[] = ARRAY['authenticated']::text[] OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')) -- EATERY-PREVIEW-KEY:supersede (1120 owns the roles)
        AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%' AND with_check IS NULL)
    UNION ALL SELECT '1119_eatery_preview_read','eatery_menu_items: exactly 2 SELECT policies; eatery_menu_items_select_preview is authenticated-only, is_previewer() AND inactive',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='eatery_menu_items') = 2
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_menu_items' AND policyname='eatery_menu_items_select_preview'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND (roles::text[] = ARRAY['authenticated']::text[] OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')) -- EATERY-PREVIEW-KEY:supersede (1120 owns the roles)
        AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%' AND with_check IS NULL)
    UNION ALL SELECT '1119_eatery_preview_read','eatery_photos: exactly 2 SELECT policies; eatery_photos_select_preview is authenticated-only, is_previewer() AND inactive',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='eatery_photos') = 2
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_photos' AND policyname='eatery_photos_select_preview'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND (roles::text[] = ARRAY['authenticated']::text[] OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')) -- EATERY-PREVIEW-KEY:supersede (1120 owns the roles)
        AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%' AND with_check IS NULL)
    UNION ALL SELECT '1119_eatery_preview_read','is_previewer(): STABLE, INVOKER, only 412cad91…, EXECUTE authenticated yes / anon no',
      EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql') -- EATERY-PREVIEW-KEY:supersede (1120 replaced the function)
      OR (COALESCE((SELECT p.provolatile = 's' AND NOT p.prosecdef AND p.prosrc LIKE '%412cad91-2e3b-41b9-8186-175dfb8afa35%'
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_previewer()')), false)
      AND COALESCE((SELECT bool_or(a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticated') AND a.privilege_type = 'EXECUTE')
                       AND NOT bool_or(a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon')) AND a.privilege_type = 'EXECUTE')
                FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure('public.is_previewer()')), false))
    UNION ALL SELECT '1120_eatery_preview_key','is_previewer(): STABLE, SECURITY DEFINER, owner postgres, search_path '''', reads the x-ada-preview-key hash, no account id',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR COALESCE((SELECT p.provolatile = 's' AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                          AND p.prosrc LIKE '%request.headers%' AND p.prosrc LIKE '%x-ada-preview-key%' AND p.prosrc LIKE '%preview_key_hashes%'
                          AND p.prosrc NOT LIKE '%412cad91%'
                   FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_previewer()')), false)
    UNION ALL SELECT '1120_eatery_preview_key','is_previewer() EXECUTE: anon + authenticated',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR COALESCE((SELECT bool_or(a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'anon') AND a.privilege_type = 'EXECUTE')
                      AND bool_or(a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'authenticated') AND a.privilege_type = 'EXECUTE')
                   FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure('public.is_previewer()')), false)
    UNION ALL SELECT '1120_eatery_preview_key','private.preview_key_hashes: exactly 1 hash, no privilege for anon / authenticated',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR (to_regclass('private.preview_key_hashes') IS NOT NULL
          -- Counted through query_to_xml: a plain FROM private.preview_key_hashes is resolved at parse time and
          -- would kill all of QUERY 1 on a database without the table (to_regclass alone cannot guard it).
          AND (CASE WHEN to_regclass('private.preview_key_hashes') IS NULL
                         OR NOT has_table_privilege(current_user, 'private.preview_key_hashes', 'SELECT') THEN NULL
                    ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM private.preview_key_hashes', false, true, '')))[1]::text::int END) = 1
          AND NOT COALESCE((SELECT bool_or(a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated')))
                            FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('private.preview_key_hashes')), false))
    -- ► BUMPED FROM 4 TO 7 BY 20261165 (vehicle_sources, dealers, vehicles _select_preview), after the 2026-11-07 apply
    --   run 42416976779 went red on this row alone; the three follow the same contract, which the rest of the row asserts.
    -- 8 since 20261178: places_select_preview_staged pairs with the places form of "unpublished", status = 'staged'.
    -- ► RETIRED BY 20261255 (Berke, answer 7, 2026-12-03): contact_events gets ce_cars_live_only, a RESTRICTIVE INSERT policy that uses
    --   NOT is_previewer() so ADA Preview taps are never counted. The count is 9 from then on and the 20261255_rental_firms token OWNS it
    --   (8 SELECT policies paired with an unpublished condition + exactly that one INSERT policy). Until the ledger records 20261255 this row is unchanged.
    UNION ALL SELECT '1120_eatery_preview_key','reuse contract (retired by 20261255 once it is applied): is_previewer() only in SELECT policies, each paired with an unpublished condition — is_active, or status = ''staged'' on places (8 since 20261178: eatery_partners, eatery_menu_items, eatery_photos, eatery_item_options, vehicle_sources, dealers, vehicles _select_preview + places_select_preview_staged — supabase/readonly/previewer_policies.sql)',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR ((SELECT count(*) FROM pg_policies WHERE coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%') = 8
          AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE (coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%')
                            AND (cmd IS DISTINCT FROM 'SELECT' OR with_check IS NOT NULL
                                 OR (qual NOT LIKE '%is_active%' AND NOT (tablename = 'places' AND qual LIKE '%''staged''%')))))
      -- Superseded by the 20261255_rental_firms token (count 9, one INSERT exception named).
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261255_rental_firms.sql')
    UNION ALL SELECT '1120_eatery_preview_key','eatery_partners_select_preview applies TO anon, authenticated',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_partners' AND policyname='eatery_partners_select_preview'
        AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%')
    UNION ALL SELECT '1120_eatery_preview_key','eatery_menu_items_select_preview applies TO anon, authenticated',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_menu_items' AND policyname='eatery_menu_items_select_preview'
        AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%')
    UNION ALL SELECT '1120_eatery_preview_key','eatery_photos_select_preview applies TO anon, authenticated',
      NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261120_eatery_preview_key.sql')
      OR EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='eatery_photos' AND policyname='eatery_photos_select_preview'
        AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual LIKE '%is_previewer()%' AND qual LIKE '%is_active%')
    -- ── 1113: connectivity_links (the eSIM landing's tile + support URLs) ──────────
    -- (1) Pre-launch DEFAULT: a reverted DEFAULT creates no named object.
    UNION ALL SELECT '1113_connectivity_links','connectivity_links.is_active DEFAULT false',
      (SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='connectivity_links' AND column_name='is_active'
          AND column_default = 'false') = 1
    -- (2) The slug vocabulary is exactly the four targets the landing renders (an exact SET).
    UNION ALL SELECT '1113_connectivity_links','connectivity_links slug CHECK is exactly tasi/turist/yenihat/support',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.connectivity_links') AND c.conname = 'connectivity_links_slug_check')
      IS NOT DISTINCT FROM ARRAY['support','tasi','turist','yenihat']
    -- (3) Exactly one permissive SELECT policy for anon + authenticated on is_active; clients SELECT-only;
    --     service_role writes (control).
    UNION ALL SELECT '1113_connectivity_links','connectivity_links: 1 SELECT policy (is_active), RLS on, clients SELECT-only, service_role writes',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.connectivity_links')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='connectivity_links') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='connectivity_links'
        AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual = 'is_active')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.connectivity_links'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.connectivity_links'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND has_table_privilege('anon', to_regclass('public.connectivity_links'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.connectivity_links'), 'SELECT')
               AND has_table_privilege('service_role', to_regclass('public.connectivity_links'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- ── 1129: connectivity_operators.logo_key — the same key format as driving_schools.logo_key ──
    UNION ALL SELECT '1129_connectivity_logo_key','connectivity_operators.logo_key CHECK is the partner-asset key format',
      COALESCE((SELECT pg_get_constraintdef(c.oid) LIKE '%logo_key IS NULL%'
                   AND pg_get_constraintdef(c.oid) LIKE '%^[a-z0-9-]+/[a-z0-9-]+$%'
                  FROM pg_constraint c
                 WHERE c.conrelid = to_regclass('public.connectivity_operators')
                   AND c.conname = 'connectivity_operators_logo_key_check'), false)
    -- ── 1104: Duyurular in the waitlist notify path ──────────────────────────────
    -- CREATE OR REPLACE only: no named object. Both bodies must name the module, and the RPC
    -- must still be closed to anon (positive control: the admin guard text is still there).
    UNION ALL SELECT '1104_duyurular_waitlist_notify','module_notif_text + notify_module_waitlist carry duyurular; RPC still admin-only, no anon EXECUTE',
      COALESCE((SELECT bool_and(pg_get_functiondef(p.oid) LIKE '%''duyurular''%') AND count(*) = 2 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname IN ('module_notif_text', 'notify_module_waitlist')), false)
      AND COALESCE((SELECT pg_get_functiondef(p.oid) LIKE '%NOT is_admin()%' FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = 'public' AND p.proname = 'notify_module_waitlist'), false)
      AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE n.nspname = 'public' AND p.proname = 'notify_module_waitlist' AND a.privilege_type = 'EXECUTE'
                         AND a.grantee IN (SELECT oid FROM pg_roles WHERE rolname = 'anon'))
    -- ── 1048: walking routes ─────────────────────────────────────────────────────
    -- (1) The pre-launch inversion. A reverted DEFAULT creates no named object; without it a
    --     route inserted without the column publishes itself before the flag flips.
    UNION ALL SELECT '1048_walking_routes','walking_routes.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='walking_routes'
          AND column_name='is_active' AND column_default = 'false')
    -- (2) Read-only to clients, DERIVED: exactly one permissive SELECT policy per table (RLS is
    --     permissive-OR, so a second widens it), and no client write privilege — has_table_privilege
    --     resolves inherited grants. Through to_regclass so an absent table reads false, not an error.
    UNION ALL SELECT '1048_walking_routes','walking tables: 1 SELECT policy each, RLS on, clients hold no write privilege',
      COALESCE((SELECT bool_and(c.relrowsecurity) FROM pg_class c
                 WHERE c.oid IN (to_regclass('public.walking_routes'), to_regclass('public.walking_route_stops'))), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='walking_routes') = 1
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='walking_route_stops') = 1
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public'
        AND tablename IN ('walking_routes','walking_route_stops') AND (cmd <> 'SELECT' OR permissive <> 'PERMISSIVE'))
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.walking_routes'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.walking_routes'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('anon', to_regclass('public.walking_route_stops'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.walking_route_stops'), 'INSERT,UPDATE,DELETE,TRUNCATE'), false)
    -- ── 1051: app_versions ───────────────────────────────────────────────────────
    -- Read-only to clients, DERIVED: exactly one permissive SELECT policy (RLS is permissive-OR,
    -- so a second could only widen it), RLS on, and no client write privilege —
    -- has_table_privilege resolves inherited grants, which a grantee-filtered count cannot see.
    -- Through to_regclass so an absent table reads false rather than raising.
    UNION ALL SELECT '1051_app_versions','app_versions: 1 SELECT policy, RLS on, clients hold no write privilege',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.app_versions')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='app_versions') = 1
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public'
        AND tablename='app_versions' AND (cmd <> 'SELECT' OR permissive <> 'PERMISSIVE'))
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.app_versions'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.app_versions'), 'INSERT,UPDATE,DELETE,TRUNCATE'), false)
      -- The positive control beside the denials: the public read must still WORK, or this
      -- token scores full marks on a table the popup can never evaluate.
      AND COALESCE(has_table_privilege('anon', to_regclass('public.app_versions'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.app_versions'), 'SELECT'), false)
    -- app_update_events: insert-only to clients and NOT readable by them. The column grant is
    -- the load-bearing half — only has_column_privilege can see it, and a whole-table INSERT
    -- grant would let a device write id/created_at and backdate a row. Paired with the
    -- POSITIVE control (the payload columns must still be insertable), because a signal
    -- nothing can write to is silently empty forever, which is the failure this table exists
    -- to detect in the first place.
    UNION ALL SELECT '1051_app_versions','app_update_events: insert-only, no client SELECT, column-scoped grant',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.app_update_events')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='app_update_events') = 3
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.app_update_events'), 'SELECT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.app_update_events'), 'SELECT,UPDATE,DELETE,TRUNCATE'), false)
      AND COALESCE(has_column_privilege('anon', to_regclass('public.app_update_events'), 'tier', 'INSERT')
               AND has_column_privilege('authenticated', to_regclass('public.app_update_events'), 'tier', 'INSERT')
               AND has_column_privilege('authenticated', to_regclass('public.app_update_events'), 'runtime_version', 'INSERT'), false)
      AND COALESCE(NOT has_column_privilege('anon', to_regclass('public.app_update_events'), 'created_at', 'INSERT')
               AND NOT has_column_privilege('authenticated', to_regclass('public.app_update_events'), 'created_at', 'INSERT'), false)
    -- The purge REPORTER's security properties, all from pg_proc, so QUERY 1 stays free of
    -- any cron reference — pg_cron lives in another schema and QUERY 2 is where that
    -- dependency belongs. The "reports only its own job" half needs cron.job and is asserted
    -- THERE, in QUERY 2, for the same reason.
    --
    -- pronargs = 0 is the security property, not a style point: with nothing to pass, no
    -- caller can steer it at another job however the body is later edited. LIMIT 5 is
    -- asserted on the definition because the in-migration behaviour probe cannot see it —
    -- at apply time the job has never run, so there are 0 rows and no cap to exceed.
    UNION ALL SELECT '1052_purge_status_reporter','app_update_events_purge_status: no args, SECURITY DEFINER, search_path set, anon-only, LIMIT 5',
      COALESCE((SELECT p.pronargs = 0 AND p.prosecdef
                   AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%')
                   AND pg_get_functiondef(p.oid) ILIKE '%limit 5%'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.app_update_events_purge_status()')), false)
      AND COALESCE(has_function_privilege('anon', to_regprocedure('public.app_update_events_purge_status()'), 'EXECUTE'), false)
      AND COALESCE(NOT has_function_privilege('authenticated', to_regprocedure('public.app_update_events_purge_status()'), 'EXECUTE'), false)
    -- The retention function exists and NO client can call it. A purge a device can trigger
    -- is a counter any device can wipe. The JOB itself is checked in QUERY 2.
    UNION ALL SELECT '1051_app_versions','purge_app_update_events exists and is not client-callable',
      to_regprocedure('public.purge_app_update_events(interval)') IS NOT NULL
      AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.purge_app_update_events(interval)'), 'EXECUTE')
               AND NOT has_function_privilege('authenticated', to_regprocedure('public.purge_app_update_events(interval)'), 'EXECUTE'), false)
    UNION ALL SELECT '20261148_partner_booking_requests_retention','purge_partner_booking_requests exists and is not client-callable',
      to_regprocedure('public.purge_partner_booking_requests()') IS NOT NULL
      AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.purge_partner_booking_requests()'), 'EXECUTE')
               AND NOT has_function_privilege('authenticated', to_regprocedure('public.purge_partner_booking_requests()'), 'EXECUTE'), false)
    -- (3) A place on a route cannot be deleted silently: place_id RESTRICT ('r'), route_id CASCADE ('c').
    --     Section E sees the constraint NAMES, which survive a change of delete action.
    UNION ALL SELECT '1048_walking_routes','walking_route_stops: place_id ON DELETE RESTRICT, route_id ON DELETE CASCADE',
      (SELECT string_agg(conname || '=' || confdeltype::text, ',' ORDER BY conname) FROM pg_constraint
        WHERE conrelid = to_regclass('public.walking_route_stops') AND contype = 'f')
      IS NOT DISTINCT FROM 'walking_route_stops_place_id_fkey=r,walking_route_stops_route_id_fkey=c'
    -- ── 1049: walking legs ───────────────────────────────────────────────────────
    -- (1) Read-only to clients and readable exactly when both places are: ONE permissive SELECT
    --     policy (a second would widen it — permissive-OR), and it must name the place status rule
    --     for BOTH ends. RLS on; no client write privilege (inherited grants resolved).
    UNION ALL SELECT '1049_walking_legs','walking_legs: RLS on, 1 SELECT policy gated on both places, no client writes',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.walking_legs')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='walking_legs') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='walking_legs'
                  AND cmd='SELECT' AND permissive='PERMISSIVE'
                  AND qual LIKE '%from_place_id%' AND qual LIKE '%to_place_id%' AND qual LIKE '%''active''%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.walking_legs'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.walking_legs'), 'INSERT,UPDATE,DELETE,TRUNCATE'), false)
    -- (2) Both foreign keys CASCADE ('c'): a leg without its place is meaningless. Section E sees
    --     the names, which survive a change of delete action.
    UNION ALL SELECT '1049_walking_legs','walking_legs: both place FKs ON DELETE CASCADE',
      (SELECT string_agg(conname || '=' || confdeltype::text, ',' ORDER BY conname) FROM pg_constraint
        WHERE conrelid = to_regclass('public.walking_legs') AND contype = 'f')
      IS NOT DISTINCT FROM 'walking_legs_from_place_id_fkey=c,walking_legs_to_place_id_fkey=c'
    -- ── 1050: purge of soft-deleted UGC ─────────────────────────────────────────
    -- The policy promises removal 30 days after deletion, held while a report is OPEN. Section C
    -- sees the name only. Body anchored on code shapes (all three DELETEs, the pending hold,
    -- the answers hold) and nobody but postgres may call it.
    UNION ALL SELECT '1050_purge_soft_deleted_ugc','purge_soft_deleted_ugc: deletes all 3 kinds, holds open reports (incl. on answers), not client-callable',
      COALESCE(pg_get_functiondef(to_regprocedure('public.purge_soft_deleted_ugc(interval)')) LIKE '%DELETE FROM reviews r%'
           AND pg_get_functiondef(to_regprocedure('public.purge_soft_deleted_ugc(interval)')) LIKE '%DELETE FROM questions q%'
           AND pg_get_functiondef(to_regprocedure('public.purge_soft_deleted_ugc(interval)')) LIKE '%DELETE FROM messages m%'
           AND pg_get_functiondef(to_regprocedure('public.purge_soft_deleted_ugc(interval)')) LIKE '%cr.status = ''pending''%'
           AND pg_get_functiondef(to_regprocedure('public.purge_soft_deleted_ugc(interval)')) LIKE '%JOIN answers a%', false)
      AND EXISTS(SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.purge_soft_deleted_ugc(interval)') AND proacl IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM pg_proc p LEFT JOIN LATERAL aclexplode(p.proacl) a ON TRUE
                      LEFT JOIN pg_roles r ON r.oid = a.grantee
                      WHERE p.oid = to_regprocedure('public.purge_soft_deleted_ugc(interval)')
                        AND a.privilege_type = 'EXECUTE' AND (a.grantee = 0 OR r.rolname IN ('anon','authenticated')))
    -- ── 1056: route medals ───────────────────────────────────────────────────────
    -- (1) Owner-only, DERIVED: exactly one permissive SELECT policy, guest-guarded; no client
    --     write privilege (inherited grants resolved) — the one write path is the DEFINER RPC.
    --     Paired with the positive control: authenticated can still SELECT, or owners see nothing.
    UNION ALL SELECT '1056_route_medals','route_medals: RLS on, 1 guest-guarded owner SELECT, no client writes, owners can read',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.route_medals')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='route_medals') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='route_medals'
                  AND cmd='SELECT' AND permissive='PERMISSIVE'
                  AND qual LIKE '%auth.uid()%' AND qual LIKE '%is_anonymous_session()%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.route_medals'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.route_medals'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('authenticated', to_regclass('public.route_medals'), 'SELECT'), false)
    -- (2) "Deleted with the account": user_id CASCADE from profiles ('c'); route_id CASCADE too.
    UNION ALL SELECT '1056_route_medals','route_medals: user_id and route_id ON DELETE CASCADE',
      (SELECT string_agg(conname || '=' || confdeltype::text, ',' ORDER BY conname) FROM pg_constraint
        WHERE conrelid = to_regclass('public.route_medals') AND contype = 'f')
      IS NOT DISTINCT FROM 'route_medals_route_id_fkey=c,route_medals_user_id_fkey=c'
    -- (3) Both RPCs DEFINER + search_path pinned, no anon/PUBLIC EXECUTE. The badge reader
    --     returns route ids ONLY (never dates) and is gated by CALLING get_student_profile — a
    --     code shape, not a word a comment could carry.
    UNION ALL SELECT '1056_route_medals','award_route_medal / get_profile_route_badges: DEFINER, pinned, not anon, ids only, gated by get_student_profile',
      (SELECT count(*) FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.award_route_medal(uuid)'),
                                                     to_regprocedure('public.get_profile_route_badges(uuid)'))
          AND p.prosecdef AND p.proconfig::text ILIKE '%search_path=public%'
          AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) = 2
      AND COALESCE(pg_get_function_result(to_regprocedure('public.get_profile_route_badges(uuid)')) = 'TABLE(route_id uuid)', false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.get_profile_route_badges(uuid)')) LIKE '%FROM get_student_profile(p_user_id)%'
           AND pg_get_functiondef(to_regprocedure('public.get_profile_route_badges(uuid)')) LIKE '%p.route_badges_public%', false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.award_route_medal(uuid)')) LIKE '%is_anonymous_session()%'
           AND pg_get_functiondef(to_regprocedure('public.award_route_medal(uuid)')) LIKE '%Europe/Istanbul%', false)
    -- (4) The switch DEFAULTs to ON (product decision). A reverted DEFAULT creates no named object.
    UNION ALL SELECT '1056_route_medals','profiles.route_badges_public: NOT NULL DEFAULT true',
      COALESCE((SELECT is_nullable = 'NO' AND column_default = 'true' FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='profiles' AND column_name='route_badges_public'), false)
    -- (5) The anonymous completion event: CHECK permits it (quoted literal).
    UNION ALL SELECT '1056_route_medals','contact_events action CHECK permits route_complete',
      COALESCE(position('''route_complete''' in (SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events')
          AND conname  = 'contact_events_action_check')) > 0, false)
    -- (6) The Ministry view: exists, security_invoker (else it runs as postgres and bypasses
    --     contact_events' admin-only RLS), anon cannot read it, and the under-5 suppression is
    --     IN the view (a code shape).
    UNION ALL SELECT '1056_route_medals','route_completions_monthly: invoker, not anon, suppresses < 5',
      COALESCE((SELECT reloptions FROM pg_class WHERE oid = to_regclass('public.route_completions_monthly'))
               @> ARRAY['security_invoker=true'], false)
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.route_completions_monthly'), 'SELECT'), false)
      AND COALESCE(pg_get_viewdef(to_regclass('public.route_completions_monthly')) LIKE '%>= 5%', false)
    -- (7) Completions must not inflate the click-through figure: the monthly contact view
    --     filters them out (a code shape in the view definition).
    UNION ALL SELECT '1056_route_medals','contact_events_monthly excludes route_complete',
      COALESCE(pg_get_viewdef(to_regclass('public.contact_events_monthly')) LIKE '%<> ''route_complete''%', false)
    -- ── 1059: KITOB hotels ───────────────────────────────────────────────────────
    -- Every token reaches hotels through to_regclass / the catalogs: QUERY 1 is one statement
    -- and a bare name on an unapplied database kills the whole report.
    -- (1) The pre-launch inversion. A reverted DEFAULT creates no named object.
    UNION ALL SELECT '1059_hotels','hotels.is_active DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='hotels'
          AND column_name='is_active' AND column_default = 'false')
    -- (2) Read-only to clients, DERIVED: exactly one permissive SELECT policy whose body gates on
    --     BOTH switches (admin's is_active, the importer's delisted_at), no client write privilege
    --     (inherited grants resolved), and the positive control — anon and authenticated can
    --     still SELECT, or go-live shows an empty tab.
    UNION ALL SELECT '1059_hotels','hotels: RLS on, the permissive SELECT policy on is_active + delisted_at, no client writes, clients can read',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.hotels')), false)
      -- total policy count RETIRED by 20261271 (partner_off_hide is the second policy; the permissive SELECT policy below stays asserted)
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='hotels'
                  AND cmd='SELECT' AND permissive='PERMISSIVE'
                  AND qual LIKE '%is_active%' AND qual LIKE '%delisted_at IS NULL%')
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.hotels'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.hotels'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('anon', to_regclass('public.hotels'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.hotels'), 'SELECT'), false)
    -- (3) The vocabularies as exact SETS (the 1038 form). Same-name DROP/ADD is invisible to E.
    --     kitob_class must match HOTEL_CLASSES in constants/hotels.js, which the importer reads.
    UNION ALL SELECT '1059_hotels','hotels_kitob_class_check is exactly the 10 KITOB classes',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.hotels') AND c.conname = 'hotels_kitob_class_check')
      IS NOT DISTINCT FROM ARRAY['apart','boutique','bungalow','holiday_village','special_certified',
                                 'star1','star2','star3','star4','star5']
    UNION ALL SELECT '1059_hotels','hotels_region_check is exactly the 7 REGIONS keys',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.hotels') AND c.conname = 'hotels_region_check')
      IS NOT DISTINCT FROM ARRAY['famagusta','iskele','karpaz','kyrenia','lefke','morphou','nicosia']
    -- A second source is a decision (and hotels_kitob_member_check keys on 'kitob').
    UNION ALL SELECT '1059_hotels','hotels_source_check is exactly {kitob}',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.hotels') AND c.conname = 'hotels_source_check')
      IS NOT DISTINCT FROM ARRAY['kitob']
    -- (4) The touch trigger ignores last_seen_at (stamped on every row every run). An
    --     unconditional body passes D while making updated_at meaningless.
    UNION ALL SELECT '1059_hotels','hotels_touch_updated_at is conditional (ignores last_seen_at)',
      COALESCE(pg_get_functiondef(to_regprocedure('public.hotels_touch_updated_at()')) LIKE '%- ''last_seen_at''%', false)
    -- (5) The contact_events MODULE vocabulary, owned here since 0910's count was retired.
    --     An exact SET: a count of 13 would pass with a module swapped out. A new module
    --     changes this array in the same commit, and that edit is the review moment.
    UNION ALL SELECT '1059_hotels','contact_events module vocabulary is exactly the 13-module set (incl. hotels)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
      IS NOT DISTINCT FROM ARRAY['accommodation','events','explore','garages','grooming','homeServices',
                                 'hotels','insurance','jobs','pets','studentHub','towing','transport']
      OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261109_contact_events_ehliyet.sql') -- EHLIYET-CONTACT-EVENTS:supersede (one count, one owner: the 1109 token owns the set once the ledger records it)
    -- ── 1060: hotel geocode provenance ─────────────────────────────────────────
    -- (1) THE TWO-WAY RULE. Coordinates exist exactly when a source does (and a timestamp with
    --     it). The half that matters most is source-without-coordinates being REFUSED: it is what
    --     stops a KITOB list update from wiping a geocoded pin while leaving its provenance
    --     behind. facilities' rule is one-way; loosening this one to match it would pass section
    --     E by name and reopen exactly that clobber. Written from the live rendering.
    UNION ALL SELECT '1060_hotels_geocode_provenance','hotels_coords_provenance_check is two-way (lat <-> source <-> geocoded_at)',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_coords_provenance_check')
               LIKE '%((lat IS NULL) = (geocode_source IS NULL))%((geocode_source IS NULL) = (geocoded_at IS NULL))%', false)
    -- (2) ⚠ RETIRED 2026-09-29 by 20261061: "hotels_geocode_source_check is exactly
    --   google_places/manual/osm/partner". 1061 removes google_places (storage policy: Places is a
    --   cross-check only). Retired, not bumped — one fact, one owner. 1062 put google_places back;
    --   the 1062 token owns the set now.
    -- (3) Tier 1..3, matched on the RENDERING ('>= 1' / '<= 3'), never on BETWEEN (the 0919 trap).
    UNION ALL SELECT '1060_hotels_geocode_provenance','hotels_geocode_tier_check is still 1..3',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.hotels')
        AND conname = 'hotels_geocode_tier_check'
        AND pg_get_constraintdef(oid) LIKE '%>= 1%' AND pg_get_constraintdef(oid) LIKE '%<= 3%')
    -- (4) The corroboration vocabulary as an exact SET. Unlike facilities this is ENFORCED, so a
    --     rewrite that drops visual_satellite (mandatory for a hand-placed pin) goes red here.
    UNION ALL SELECT '1060_hotels_geocode_provenance','hotels_geocode_corroboration_check is exactly the 8-term vocabulary',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.hotels') AND c.conname = 'hotels_geocode_corroboration_check')
      IS NOT DISTINCT FROM ARRAY['address_town','google_places','name_match','osm','phone_exchange',
                                 'phone_match','region_audit','visual_satellite']
    -- ── 1061: google_place_id ───────────────────────────────────────────────────
    -- (1)+(2) ⚠ RETIRED 2026-09-29 by 20261062: "source set is exactly manual/osm/partner" and
    --   "no hotel row has geocode_source = google_places". Berke reversed the policy the same day:
    --   hotels take corroborated Google pins as a known risk. The 1062 token owns the set.
    -- (3) google_place_id is format-checked AND unique (two hotels, one Place = a wrong match).
    UNION ALL SELECT '1061_hotels_places_crosscheck','hotels.google_place_id: format CHECK + UNIQUE',
      EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.hotels')
        AND conname = 'hotels_google_place_id_check' AND pg_get_constraintdef(oid) LIKE '%google_place_id ~%')
      AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.hotels')
        AND conname = 'hotels_google_place_id_key' AND contype = 'u')
    -- ── 1062: Google Places pins allowed again (known risk) ─────────────────────
    -- (1) The source vocabulary as an exact SET. A same-name DROP/ADD that dropped a value would
    --     pass E by name.
    UNION ALL SELECT '1062_hotels_google_places','hotels_geocode_source_check is exactly google_places/manual/osm/partner',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c,
              LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.hotels') AND c.conname = 'hotels_geocode_source_check')
      IS NOT DISTINCT FROM ARRAY['google_places','manual','osm','partner']
    -- (2) The traceability rule's body, not just its name: google_places ⇒ place id AND tier 2.
    UNION ALL SELECT '1062_hotels_google_places','hotels_google_places_traceable_check requires google_place_id and tier 2',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_google_places_traceable_check')
               LIKE '%google_places%google_place_id IS NOT NULL%geocode_tier = 2%', false)
    -- ── 1063: KITOB guide content ───────────────────────────────────────────────
    -- (1) THE BUCKET FLAG. Only storage.buckets.public says whether hotel photos render; a bucket
    --     flipped private serves nothing and no named object changes. Limits asserted with it.
    UNION ALL SELECT '1063_hotels_kitob_guide','bucket hotel-images is PUBLIC, 2 MB, jpeg/webp, and no storage policy names it',
      COALESCE((SELECT public AND file_size_limit = 2097152 AND allowed_mime_types = ARRAY['image/jpeg','image/webp']
                  FROM storage.buckets WHERE id = 'hotel-images'), false)
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
                      AND COALESCE(qual,'') || COALESCE(with_check,'') LIKE '%hotel-images%')
    -- (2) Description keys are FULL language names: the allow-list carries 'English' and no ISO
    --     code. A rewrite to 'en' keys passes E by name and matches nothing in the app, silently.
    UNION ALL SELECT '1063_hotels_kitob_guide','hotels_description_i18n_check allows full language names only, string values',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_description_i18n_check')
               LIKE '%''English''%''Turkish''%jsonb_path_exists%', false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_description_i18n_check')
               NOT LIKE '%''en''%', false)
    -- (3) A photo and its source travel together (the credit reads photo_source).
    UNION ALL SELECT '1063_hotels_kitob_guide','hotels_photo_source_check is two-way with photo_url',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_photo_source_check')
               LIKE '%(photo_url IS NULL) = (photo_source IS NULL)%', false)
    -- ── 1064: gallery + nine-language description cap ───────────────────────────
    -- (1) The gallery is tied to the cover: present exactly with photo_url, element 1 IS
    --     photo_url, and no NULL element (array_to_string skips NULLs, so the https regex alone
    --     cannot see one). Read from the rendering.
    UNION ALL SELECT '1064_hotels_gallery','hotels_gallery_check: two-way with photo_url, cover first, no NULL element',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_gallery_check')
               LIKE '%(gallery_urls IS NULL) = (photo_url IS NULL)%gallery_urls[1] = photo_url%', false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_gallery_check')
               LIKE '%array_position(gallery_urls, NULL%) IS NULL%', false)   -- renders NULL::text
    -- (2) The description byte cap is 40000 (nine languages; 12000 refused 37 of 95). The 1063
    --     token owns the key allow-list; this one owns the number.
    UNION ALL SELECT '1064_hotels_gallery','hotels_description_i18n_check caps at 40000 bytes',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_description_i18n_check')
               LIKE '%octet_length((description_i18n)::text) <= 40000%', false)
    -- (1) 'commons' is an allowed photo source (the 1063 token owns the two-way clause).
    UNION ALL SELECT '1065_hotels_commons_credit','hotels_photo_source_check allows commons',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_photo_source_check')
               LIKE '%''commons''::text%', false)
    -- (2) The credit travels with 'commons' and nothing else, NULL-safe: IS NOT DISTINCT FROM
    --     renders as NOT (… IS DISTINCT FROM …). The plain `=` form lets a credit sit on a
    --     photo-less row, because a CHECK passes on NULL.
    UNION ALL SELECT '1065_hotels_commons_credit','hotels_photo_credit_check: credit exactly with commons, NULL-safe',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_photo_credit_check')
               LIKE '%NOT (photo_source IS DISTINCT FROM ''commons''::text)) = (photo_credit IS NOT NULL)%', false)
    -- ── 1066: notifications.type ────────────────────────────────────────────────
    -- (1) Every function that inserts a notification sets `type`. DERIVED: the writer set is
    --     read from pg_proc, not named, so an eighth writer that forgets goes red here. Seven
    --     since 20261196 added marketplace_photo_review_reminder (admin push when Bandabuliya
    --     photos wait; it sets type 'admin_alert'); probe run 43428984651 printed exactly these
    --     seven. A legitimate new writer bumps the count in the same PR, saying why.
    --     Nine since 20261241 added dovec_health_watchdog (admin push when the Döveç sync or an enquiry goes wrong; sets type
    --     'admin_alert', 4-column INSERT, one row per admin).
    --     Eight since 20261211 added data_jobs_watchdog (admin push when a data job needs attention;
    --     it sets type 'admin_alert', 4-column INSERT, one row per admin).
    --     20261087 appended conversation_id to notify_new_message's column list, so the anchor
    --     ends at `type` (`type)` or `type, conversation_id)`); 1087's own token owns the rest.
    --     Ten since 20261241 added dovec_health_watchdog (admin alerts) and 20261242 added dovec_notify_undelivered (the one in-app notice when a Dovec enquiry could not be
    --     delivered; it sets type 'dovec_undelivered', 4-column INSERT, one row per enquiry). It is the first writer with
    --     search_path '' and so writes `public.notifications`: the anchors accept the qualified spelling too.
    --     Eleven since 20261257 added rental_close_months (the daily Araç Kiralama close: when it created monthly rows it inserts one admin_alert notice per
    --     admin, "<N> rental firms' monthly numbers are ready"; sets type, 4-column INSERT with the public. qualifier). Berke, 2026-11-13 rule.
    UNION ALL SELECT '1066_notification_type','11 notification writers, all eleven set type, none uses the 3-column INSERT',
      COALESCE((SELECT count(*) = 11
                   AND bool_and(p.prosrc LIKE '%INSERT INTO notifications (user_id, title, body, type%) VALUES%'
                             OR p.prosrc LIKE '%INSERT INTO public.notifications (user_id, title, body, type%) VALUES%')
                   AND NOT bool_or(p.prosrc LIKE '%INSERT INTO notifications (user_id, title, body) VALUES%'
                                OR p.prosrc LIKE '%INSERT INTO public.notifications (user_id, title, body) VALUES%')
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public' AND p.prosrc ~* 'insert\s+into\s+(public\.)?notifications\M'), false)
    -- ── 1067: the ledger table's comment names the supabase-migrate workflow ────
    -- A COMMENT creates no named object. Both halves: the new sentence, and the 20260903
    -- text it extends (what a baseline row does and does not prove) still leading it.
    UNION ALL SELECT '1067_ledger_comment_supabase_migrate','schema_migrations_applied comment names supabase-migrate and keeps the baseline caveat',
      COALESCE(obj_description(to_regclass('public.schema_migrations_applied'), 'pg_class')
                 LIKE 'One row per applied migration.%Baseline rows%supabase-migrate GitHub Actions workflow%', false)
    -- ── 1068: a live Novest listing with no photo is hidden (RESTRICTIVE policy) ──
    -- (1) The policy: RESTRICTIVE, SELECT, and the three arms as code shapes. A PERMISSIVE
    --     copy would OR with props_select_public and hide nothing.
    UNION ALL SELECT '1068_novest_hide_photoless','props_hide_photoless_novest is RESTRICTIVE SELECT on novest + is_admin() + property_has_photo(id)',
      EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='properties'
        AND policyname='props_hide_photoless_novest' AND permissive='RESTRICTIVE' AND cmd='SELECT'
        AND qual LIKE '%novest%' AND qual LIKE '%is_admin()%' AND qual LIKE '%property_has_photo(id)%')
    -- (2) The count of properties policies is RETIRED by 20261271 (partner_off_hide is the ninth; that token owns the hide policy; the apply prints and checks the full set).
    -- (3) The helper: DEFINER (so property_images' policy, which reads properties, is never
    --     entered — no 42P17 cycle), search_path pinned, STABLE, and EXECUTE-able by anon —
    --     the positive control: a helper nobody can run makes every guest read error.
    UNION ALL SELECT '1068_novest_hide_photoless','private.property_has_photo: DEFINER, search_path pinned, STABLE, anon can execute',
      COALESCE((SELECT p.prosecdef AND p.provolatile = 's'
                   AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%')
                  FROM pg_proc p WHERE p.oid = to_regprocedure('private.property_has_photo(uuid)')), false)
      AND COALESCE(has_function_privilege('anon', to_regprocedure('private.property_has_photo(uuid)'), 'EXECUTE'), false)
    -- ── 1070: Live Scores ───────────────────────────────────────────────────────
    -- (1) Pre-launch DEFAULT. A reverted DEFAULT creates no named object.
    UNION ALL SELECT '1070_live_scores','leagues.enabled DEFAULT false',
      EXISTS(SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='leagues' AND column_name='enabled' AND column_default = 'false')
    -- (2) The module's FULL policy set: 15 on the eleven tables (7 public SELECT, 7 editor
    --     writes, 1 own-row editor read). This token owns that count.
    UNION ALL SELECT '1070_live_scores','live-scores tables carry exactly 15 policies, RLS on all 11',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN
         ('leagues','teams','matches','match_events','f1_races','f1_results','f1_standings',
          'api_quota_log','api_request_log','live_sync_state','live_score_editors')) = 15
      AND (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname='public' AND c.relrowsecurity AND c.relname IN
              ('leagues','teams','matches','match_events','f1_races','f1_results','f1_standings',
               'api_quota_log','api_request_log','live_sync_state','live_score_editors')) = 11
    -- (3) Editor writes are bound to a MANUAL league, and exclude guests (via is_score_editor).
    UNION ALL SELECT '1070_live_scores','matches_editor_insert/update bind league_id to a manual league',
      (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='matches'
          AND policyname IN ('matches_editor_insert','matches_editor_update')
          AND with_check LIKE '%FROM leagues l%' AND with_check LIKE '%is_score_editor()%') = 2
    UNION ALL SELECT '1070_live_scores','is_score_editor excludes guests, DEFINER, search_path pinned',
      COALESCE((SELECT p.prosecdef AND p.prosrc LIKE '%NOT public.is_anonymous_session()%'
                   AND EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%')
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_score_editor()')), false)
    -- (4) The quota fence: 90, and no client may spend it. Positive control: service_role can.
    UNION ALL SELECT '1070_live_scores','claim_api_request caps at 90, service_role only',
      COALESCE((SELECT p.prosrc LIKE '%requests_used < 90%' FROM pg_proc p
                 WHERE p.oid = to_regprocedure('public.claim_api_request(text)')), false)
      AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.claim_api_request(text)'), 'EXECUTE')
               AND NOT has_function_privilege('authenticated', to_regprocedure('public.claim_api_request(text)'), 'EXECUTE')
               AND has_function_privilege('service_role', to_regprocedure('public.claim_api_request(text)'), 'EXECUTE'), false)
    -- (5) Realtime: the app subscribes to these three; without them it shows stale scores silently.
    UNION ALL SELECT '1070_live_scores','supabase_realtime publishes matches, match_events, f1_results',
      (SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public'
          AND tablename IN ('matches','match_events','f1_results')) = 3
    -- ── 1071: Live Scores follow-up ─────────────────────────────────────────────
    -- (1) A deleted KTFF fixture reaches filtered Realtime subscriptions only with the full old
    --     row in the WAL. relreplident 'f' = FULL; 'd' (default) carries the PK alone.
    UNION ALL SELECT '1071_live_scores_followup','matches + match_events are REPLICA IDENTITY FULL',
      (SELECT string_agg(relname || '=' || relreplident::text, ',' ORDER BY relname) FROM pg_class
        WHERE oid IN (to_regclass('public.matches'), to_regclass('public.match_events')))
      IS NOT DISTINCT FROM 'match_events=f,matches=f'
    -- (2) No phone fetches from the provider: logo_url may point at the team-logos bucket only.
    --     Same-name DROP/ADD, so E sees the name and not the rule.
    UNION ALL SELECT '1071_live_scores_followup','teams_logo_check admits the team-logos bucket and nothing else',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.teams') AND conname = 'teams_logo_check')
               LIKE '%supabase\\.co/storage/v1/object/public/team-logos/%', false)
    -- (3) The bucket is public with its limits, and no storage policy names it (only the sync,
    --     as service_role, writes; storage.objects stays at the 1042 baseline of 36).
    UNION ALL SELECT '1071_live_scores_followup','bucket team-logos is PUBLIC, 512 KB, png/jpeg/webp, and no storage policy names it',
      COALESCE((SELECT public AND file_size_limit = 524288 AND allowed_mime_types = ARRAY['image/png','image/jpeg','image/webp']
                  FROM storage.buckets WHERE id = 'team-logos'), false)
      AND NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
                      AND COALESCE(qual,'') || COALESCE(with_check,'') LIKE '%team-logos%')
    -- (4) An F1 session has no round on the free plan: round nullable, keyed by api_race_id.
    UNION ALL SELECT '1071_live_scores_followup','f1_races.round is nullable',
      EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='f1_races' AND column_name='round' AND is_nullable='YES')
    -- ── 1073: the score-editor membership is exactly Berke's customer account ──────
    -- A second editor is a decision with its own migration; this edit is the review moment.
    UNION ALL SELECT '1073_live_scores_editor_grant','live_score_editors is exactly the one granted account',
      (SELECT string_agg(user_id::text, ',' ORDER BY user_id) FROM public.live_score_editors)
      IS NOT DISTINCT FROM '412cad91-2e3b-41b9-8186-175dfb8afa35'
    -- ── 1077: international + UEFA club football ───────────────────────────────
    -- (1) The club order the Football tab renders, derived from the rows (internationals,
    --     country = 'World', sit at 20–49 between Süper Lig and the Champions League).
    UNION ALL SELECT '1077_live_scores_international','football club order: KTFF, Süper Lig, UCL, UEL, UECL, Super Cup, PL, La Liga, Serie A, Bundesliga, Ligue 1',
      (SELECT string_agg(coalesce(external_id, 'KTFF'), ',' ORDER BY sort_order, external_id) FROM public.leagues
        WHERE sport = 'football' AND enabled AND country IS DISTINCT FROM 'World')
      IS NOT DISTINCT FROM 'KTFF,203,2,3,848,531,39,140,135,78,61'
    -- (2) 28 enabled internationals, all inside the 20–49 band the order relies on.
    UNION ALL SELECT '1077_live_scores_international','28 enabled internationals (country World), sorted 20–49',
      (SELECT count(*) FROM public.leagues WHERE sport = 'football' AND enabled AND country = 'World') = 28
      AND NOT EXISTS (SELECT 1 FROM public.leagues WHERE sport = 'football' AND country = 'World'
                       AND sort_order NOT BETWEEN 20 AND 49)
    -- ── 1079: pharmacy_coords is readable by the app and writable by no app role ──
    -- (1) DERIVED: RLS on, exactly one policy (a permissive SELECT to anon + authenticated; a
    --     second would OR in), no client write privilege (inherited grants resolved), and the
    --     positive control — both roles can still SELECT, or every duty distance silently
    --     falls back to facilities. Through to_regclass so an absent table reads false.
    UNION ALL SELECT '1079_pharmacy_coords_read_seed_pins','pharmacy_coords: RLS on, 1 permissive SELECT policy to anon+authenticated, no client writes, clients can read',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.pharmacy_coords')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='pharmacy_coords') = 1
      AND EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='pharmacy_coords'
                  AND policyname='pharmacy_coords_select_public' AND cmd='SELECT' AND permissive='PERMISSIVE'
                  AND roles @> ARRAY['anon','authenticated']::name[] AND cardinality(roles) = 2)
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.pharmacy_coords'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.pharmacy_coords'), 'INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('anon', to_regclass('public.pharmacy_coords'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.pharmacy_coords'), 'SELECT'), false)
    -- (2) KTEB's 'ÖZVOL' typo stays out of the roster. gen-duty-roster-sql.mjs fixes it at load;
    --     a load that bypassed the generator is the only way this goes red.
    UNION ALL SELECT '1079_pharmacy_coords_read_seed_pins','duty_list carries no ÖZVOL ECZANESİ (typo of ÖZYOL)',
      NOT EXISTS(SELECT 1 FROM public.duty_list WHERE name = 'ÖZVOL ECZANESİ')
    -- ── 1080: pharmacy_coords speaks the roster's region vocabulary ───────────────
    -- An exact SET (the 1059 form): a bare 'Mesarya' coming back, or any tenth value, is a
    -- review moment. The app's region gate keeps a 'Mesarya' arm as a safety net only.
    UNION ALL SELECT '1080_pharmacy_coords_mesarya_split','pharmacy_coords.region is exactly the 9 KTEB regions (no bare Mesarya)',
      (SELECT array_agg(DISTINCT region COLLATE "C" ORDER BY region COLLATE "C") FROM public.pharmacy_coords)   -- C: prod's collation is linguistic
      IS NOT DISTINCT FROM ARRAY['Alt Mesarya','Gazimağusa','Girne','Güzelyurt','Karpaz','Lefke','Lefkoşa','Üst Mesarya','İskele']
    -- ── 1085: every pharmacy_coords row carries a pin ───────────────────────────
    -- 20261085 pinned the last four. A new roster name without a pin turns this red: pin it.
    UNION ALL SELECT '1085_pharmacy_coords_last_four_pins','pharmacy_coords: no row without lat/lng',
      NOT EXISTS(SELECT 1 FROM public.pharmacy_coords WHERE lat IS NULL OR lng IS NULL)

    -- ══ the read-only role can run QUERY 1 (20261081) ═══════════════════════
    -- A grant creates no named object. Without it, QUERY 1 aborts with 42501 under the
    -- migration-status workflow (supabase_read_only_user) at the 1035/1036 calls. The pair:
    -- the role holds EXECUTE on both, and anon still holds it on neither.
    UNION ALL SELECT '1081_readonly_role_runs_verify_schema','supabase_read_only_user can EXECUTE may_initiate_by_age + is_listed_student; anon cannot',
      COALESCE(has_function_privilege('supabase_read_only_user', to_regprocedure('public.may_initiate_by_age(uuid,uuid)'), 'EXECUTE')
           AND has_function_privilege('supabase_read_only_user', to_regprocedure('public.is_listed_student(uuid)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.may_initiate_by_age(uuid,uuid)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.is_listed_student(uuid)'), 'EXECUTE'), false)
    -- ── 1083: HotelRunner booking ───────────────────────────────────────────────
    -- (1) The 'book' action. Same DROP/ADD of the same name as 1014/1046/1056, so the E-section
    --     name token cannot see it. Quoted literal, as the maps/route_complete tokens.
    UNION ALL SELECT '1083_hotels_hotelrunner','contact_events action CHECK permits book',
      COALESCE(position('''book''' in (SELECT pg_get_constraintdef(oid) FROM pg_constraint
        WHERE conrelid = to_regclass('public.contact_events')
          AND conname  = 'contact_events_action_check')) > 0, false)
    -- (2) The link is https-only with no whitespace, <= 2048. Written from the rendering.
    UNION ALL SELECT '1083_hotels_hotelrunner','hotels_hotelrunner_url_check is https-only, no whitespace, <= 2048',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.hotels') AND conname = 'hotels_hotelrunner_url_check')
               LIKE '%''^https://\\S+$''::text%<= 2048%', false)
    -- ── 20261225: contact_events module 'news' (Veles Bit Postası Home banner). DROP/ADD of the
    --    SAME CHECK name, so the E-section name token cannot see it. Quoted literal, as 'book' above.
    UNION ALL SELECT '20261225_contact_events_news','contact_events module vocabulary is exactly the 18-module set (incl. news)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
      IS NOT DISTINCT FROM ARRAY['accommodation','cars','connectivity','eatery','ehliyet','events','explore','garages','grooming',
                                 'homeServices','hotels','insurance','jobs','news','pets','studentHub','towing','transport']
    OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261229_dovec_projects.sql') -- DOVEC-CONTACT-EVENTS:supersede (one count, one owner: the 20261229 token owns the set once the ledger records it)
    -- ── 20261229: contact_events module 'dovec' (thank-you screen WhatsApp taps). Owner of the set.
    UNION ALL SELECT '20261229_dovec_projects','contact_events module vocabulary is exactly the 19-module set (incl. dovec)',
      (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
         FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
        WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
      IS NOT DISTINCT FROM ARRAY['accommodation','cars','connectivity','dovec','eatery','ehliyet','events','explore','garages','grooming',
                                 'homeServices','hotels','insurance','jobs','news','pets','studentHub','towing','transport']
    -- ── 1084: contact_events — the app writes a random per-tap id (outbox dedupe) ──
    -- A GRANT creates no named object, so only a token sees it. The outbox (utils/logContactEvent.js)
    -- sends its own id and treats a primary-key conflict as "delivered"; without this grant every
    -- explicit-id insert is refused (42501) and the outbox drops the tap as un-sendable. created_at
    -- must STAY unwritable (positive control beside the grant; 0910 owns that fact too).
    UNION ALL SELECT '1084_contact_events_client_id','contact_events.id INSERT-able by anon + authenticated; created_at still not',
      COALESCE(has_column_privilege('anon', to_regclass('public.contact_events'), 'id', 'INSERT')
           AND has_column_privilege('authenticated', to_regclass('public.contact_events'), 'id', 'INSERT')
           AND NOT has_column_privilege('anon', to_regclass('public.contact_events'), 'created_at', 'INSERT')
           AND NOT has_column_privilege('authenticated', to_regclass('public.contact_events'), 'created_at', 'INSERT'), false)
    -- ── 1087: notifications.conversation_id ──────────────────────────────────────
    -- (1) SET NULL, never CASCADE: a deleted thread must leave the notification in place
    --     (it then opens the Messages tab). Written from the live rendering.
    UNION ALL SELECT '1087_notifications_conversation_id','notifications_conversation_id_fkey is ON DELETE SET NULL to conversations',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint
                 WHERE conrelid = to_regclass('public.notifications') AND conname = 'notifications_conversation_id_fkey')
               = 'FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL', false)
    -- (2) notify_new_message writes the thread into the row and 'type' into the push data.
    --     Positive and negative: the 4-column INSERT (20261066) is gone from this function.
    UNION ALL SELECT '1087_notifications_conversation_id','notify_new_message stores conversation_id and pushes type=message',
      COALESCE((SELECT p.prosrc LIKE '%INSERT INTO notifications (user_id, title, body, type, conversation_id) VALUES (v_to, v_title, v_text, ''message'', v_conv)%'
                   AND p.prosrc LIKE '%''screen'', ''conversation'', ''type'', ''message''%'
                   AND p.prosrc NOT LIKE '%INSERT INTO notifications (user_id, title, body, type) VALUES%'
                  FROM pg_proc p WHERE p.oid = to_regprocedure('public.notify_new_message(uuid)')), false)
    -- (3) The SET NULL above runs as an UPDATE that any trigger on notifications would see
    --     (the 20261029 bug class). None exist; one appearing is the moment to re-run the
    --     migration's rolled-back deletion test against it.
    UNION ALL SELECT '1087_notifications_conversation_id','notifications has no triggers (SET NULL premise)',
      COALESCE((SELECT count(*) = 0 FROM pg_trigger WHERE tgrelid = to_regclass('public.notifications') AND NOT tgisinternal), false)
    -- ── 1088: clients may mark a notification read, and nothing else ────────────
    -- A GRANT/REVOKE creates no named object. DERIVED over every column: authenticated may
    -- UPDATE exactly `read`; neither client role may INSERT or UPDATE anything else (so only
    -- the postgres-owned DEFINER writers set conversation_id). Positive control beside it:
    -- the mark-read column is still writable and service_role still inserts (duty push).
    UNION ALL SELECT '1088_notifications_lock_client_writes','notifications: client UPDATE = {read} only, no client INSERT; service_role INSERT kept',
      COALESCE((SELECT bool_and(
                    NOT has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
                AND NOT has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
                AND NOT has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
                AND has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE') = (a.attname = 'read'))
                  AND has_table_privilege('service_role', to_regclass('public.notifications'), 'INSERT')
                  AND bool_or(a.attname = 'read')
                 FROM pg_attribute a
                WHERE a.attrelid = to_regclass('public.notifications') AND a.attnum > 0 AND NOT a.attisdropped), false)
    -- ── 1089: a signed-in user can delete their own notifications ("Clear all") ───
    -- Before it, no PERMISSIVE DELETE policy existed and a client delete matched 0 rows with
    -- no error. Owns the notifications policy set: 7, and exactly one permissive DELETE —
    -- owner-scoped, TO authenticated (guests stay out via the RESTRICTIVE no_anon_delete).
    UNION ALL SELECT '1089_notifications_delete_own','notifications: 7 policies, the only permissive DELETE is TO authenticated USING (user_id = auth.uid())',
      COALESCE((SELECT count(*) = 7
                   AND count(*) FILTER (WHERE permissive = 'PERMISSIVE' AND cmd IN ('DELETE', 'ALL')) = 1
                   AND bool_or(policyname = 'users delete own notifications' AND permissive = 'PERMISSIVE' AND cmd = 'DELETE'
                               AND roles = '{authenticated}' AND qual = '(user_id = auth.uid())')
                   AND bool_or(policyname = 'no_anon_delete_notifications' AND permissive = 'RESTRICTIVE' AND cmd = 'DELETE')
                  FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifications'), false)
    -- ── 1092: check-ins ──────────────────────────────────────────────────────────
    -- (1) RLS on, exactly two guest-guarded OWNER policies (read + delete), no client
    --     INSERT/UPDATE, anon nothing. The feed is the only way to see anyone else's.
    UNION ALL SELECT '1092_checkins','checkins: RLS on, 2 guest-guarded owner policies, no client insert/update, anon nothing',
      COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.checkins')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='checkins') = 2
      AND (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='checkins'
            AND qual LIKE '%auth.uid()%' AND qual LIKE '%is_anonymous_session()%') = 2
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.checkins'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.checkins'), 'INSERT,UPDATE,TRUNCATE')
               AND has_table_privilege('authenticated', to_regclass('public.checkins'), 'SELECT')
               AND has_table_privilege('authenticated', to_regclass('public.checkins'), 'DELETE'), false)
    -- (2) No location column on the row, ever (derived, not a name list).
    UNION ALL SELECT '1092_checkins','checkins has no coordinate/accuracy column',
      (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='checkins'
        AND (column_name ILIKE '%lat%' OR column_name ILIKE '%lng%' OR column_name ILIKE '%lon%' OR column_name ILIKE '%accura%')) = 0
      AND to_regclass('public.checkins') IS NOT NULL
    -- (3) Both FKs CASCADE (account deletion; never SET NULL).
    UNION ALL SELECT '1092_checkins','checkins: user_id and place_id ON DELETE CASCADE',
      (SELECT string_agg(conname || '=' || confdeltype::text, ',' ORDER BY conname) FROM pg_constraint
        WHERE conrelid = to_regclass('public.checkins') AND contype = 'f')
      IS NOT DISTINCT FROM 'checkins_place_id_fkey=c,checkins_user_id_fkey=c'
    -- (4) The rules. 1092 held them inline in check_in(); 20261093 moved them into
    --     checkin_guard_person + checkin_write so the ADA and Google paths share one copy.
    --     Rewritten 2026-10-07 against the 1093 shape (both files apply together): check_in
    --     keeps the guest guard and calls both helpers; the helpers carry 150 m, (0, 50],
    --     the TRNC day and the 30/day cap. Neither helper is callable by any API role.
    UNION ALL SELECT '1092_checkins','check_in: DEFINER, guest-guarded, via checkin_guard_person + checkin_write (150 m, accuracy <= 50, Europe/Istanbul day)',
      COALESCE((SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.check_in(uuid,double precision,double precision,double precision)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.check_in(uuid,double precision,double precision,double precision)')) LIKE '%is_anonymous_session()%'
           AND pg_get_functiondef(to_regprocedure('public.check_in(uuid,double precision,double precision,double precision)')) LIKE '%checkin_guard_person(v_me)%'
           AND pg_get_functiondef(to_regprocedure('public.check_in(uuid,double precision,double precision,double precision)')) LIKE '%FROM checkin_write(%'
           AND pg_get_functiondef(to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) LIKE '%p_place_lng) > 150 THEN%'
           AND pg_get_functiondef(to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) LIKE '%p_accuracy <= 50%'
           AND pg_get_functiondef(to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) LIKE '%Europe/Istanbul%'
           AND pg_get_functiondef(to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')) LIKE '%>= 30 THEN%'
           AND pg_get_functiondef(to_regprocedure('public.checkin_guard_person(uuid)')) LIKE '%NOTICE_REQUIRED%', false)
    -- (5) The feed's visibility filter: the author's switch, blocks both ways, ban, guest guard.
    --     Signature is 1093's (p_google_place_id appended; the 4-argument form is dropped).
    UNION ALL SELECT '1092_checkins','get_checkin_feed: DEFINER, checkins_public + blocks + ban + guest guard',
      COALESCE((SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.get_checkin_feed(uuid,timestamp with time zone,uuid,integer,text)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.get_checkin_feed(uuid,timestamp with time zone,uuid,integer,text)')) LIKE '%p.checkins_public IS TRUE%'
           AND pg_get_functiondef(to_regprocedure('public.get_checkin_feed(uuid,timestamp with time zone,uuid,integer,text)')) LIKE '%FROM blocks b%'
           AND pg_get_functiondef(to_regprocedure('public.get_checkin_feed(uuid,timestamp with time zone,uuid,integer,text)')) LIKE '%ugc_banned_until%'
           AND pg_get_functiondef(to_regprocedure('public.get_checkin_feed(uuid,timestamp with time zone,uuid,integer,text)')) LIKE '%is_anonymous_session()%', false)
    -- (6) checkins_public has NO DEFAULT (decided once, at consent, by DOB). A DEFAULT
    --     added later would silently publish every new account. A DEFAULT creates no object.
    UNION ALL SELECT '1092_checkins','profiles.checkins_public: nullable, NO DEFAULT',
      COALESCE((SELECT is_nullable = 'YES' AND column_default IS NULL FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='profiles' AND column_name='checkins_public'), false)
    -- (7) The adult-only default lives in accept_checkin_notice, and only fills a NULL.
    UNION ALL SELECT '1092_checkins','accept_checkin_notice: DEFINER, COALESCE(checkins_public, adult by DOB)',
      COALESCE((SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.accept_checkin_notice(text)')), false)
      AND COALESCE(pg_get_functiondef(to_regprocedure('public.accept_checkin_notice(text)')) LIKE '%COALESCE(p.checkins_public,%'
           AND pg_get_functiondef(to_regprocedure('public.accept_checkin_notice(text)')) LIKE '%interval ''18 years''%', false)
    -- ── 1093: check-ins at Google places ─────────────────────────────────────────
    -- (1) Exactly one of the two place columns; the per-day UNIQUE for Google rows.
    UNION ALL SELECT '1093_checkins_google_places','checkins: num_nonnulls(place_id, google_place_id) = 1 + partial UNIQUE per Google place per day',
      COALESCE((SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.checkins') AND conname = 'checkins_one_place')
               = 'CHECK ((num_nonnulls(place_id, google_place_id) = 1))', false)
      AND COALESCE((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'checkins_one_per_day_google')
               LIKE 'CREATE UNIQUE INDEX%(user_id, google_place_id, checked_in_on) WHERE (google_place_id IS NOT NULL)', false)
    -- (2) Google Maps Content: the pins table holds ONLY id + lat/lng + fetched_at (SST §14.3).
    --     DERIVED from the catalog: a name/types/address column appearing turns this red.
    UNION ALL SELECT '1093_checkins_google_places','google_place_pins columns are exactly fetched_at, google_place_id, latitude, longitude',
      (SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'google_place_pins')
      IS NOT DISTINCT FROM 'fetched_at,google_place_id,latitude,longitude'
    -- (3) Both new tables: RLS on, no policies, no client privilege; service_role writes.
    UNION ALL SELECT '1093_checkins_google_places','google_place_pins + google_places_usage: RLS on, 0 policies, no anon/authenticated privilege, service_role writes',
      COALESCE((SELECT bool_and(c.relrowsecurity) AND count(*) = 2 FROM pg_class c
                 WHERE c.oid IN (to_regclass('public.google_place_pins'), to_regclass('public.google_places_usage'))), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('google_place_pins','google_places_usage')) = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.google_place_pins'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.google_place_pins'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('anon', to_regclass('public.google_places_usage'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND NOT has_table_privilege('authenticated', to_regclass('public.google_places_usage'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
               AND has_table_privilege('service_role', to_regclass('public.google_place_pins'), 'SELECT,INSERT,UPDATE,DELETE')
               AND has_table_privilege('service_role', to_regclass('public.google_places_usage'), 'SELECT,INSERT,UPDATE,DELETE'), false)
    -- (4) check_in_google is the Edge Function's alone (service_role, no client role), and
    --     reuses the shared rules. Positive control beside it: service_role CAN execute.
    UNION ALL SELECT '1093_checkins_google_places','check_in_google: service_role only, guest check via auth.users, shared helpers',
      COALESCE(has_function_privilege('service_role', to_regprocedure('public.check_in_google(uuid,text,double precision,double precision,double precision,double precision,double precision,boolean)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.check_in_google(uuid,text,double precision,double precision,double precision,double precision,double precision,boolean)'), 'EXECUTE')
           AND NOT has_function_privilege('anon', to_regprocedure('public.check_in_google(uuid,text,double precision,double precision,double precision,double precision,double precision,boolean)'), 'EXECUTE')
           AND NOT has_function_privilege('authenticated', to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'), 'EXECUTE')
           AND NOT has_function_privilege('service_role', to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'), 'EXECUTE')
           AND pg_get_functiondef(to_regprocedure('public.check_in_google(uuid,text,double precision,double precision,double precision,double precision,double precision,boolean)')) LIKE '%u.is_anonymous IS NOT TRUE%'
           AND pg_get_functiondef(to_regprocedure('public.check_in_google(uuid,text,double precision,double precision,double precision,double precision,double precision,boolean)')) LIKE '%FROM checkin_write(%', false)
    -- (5) Pins: 29-day read filter + only VISIBLE authors' check-ins make a pin.
    UNION ALL SELECT '1093_checkins_google_places','get_google_place_pins: 29-day filter, visible authors only, no anon',
      COALESCE(pg_get_functiondef(to_regprocedure('public.get_google_place_pins()')) LIKE '%interval ''29 days''%'
           AND pg_get_functiondef(to_regprocedure('public.get_google_place_pins()')) LIKE '%p.checkins_public IS TRUE%'
           AND NOT has_function_privilege('anon', to_regprocedure('public.get_google_place_pins()'), 'EXECUTE')
           AND has_function_privilege('authenticated', to_regprocedure('public.get_google_place_pins()'), 'EXECUTE'), false)
    -- ── 1095 institutions.country + the reciprocity join.
    -- (1) The TRNC rows: 24 XN (23 active + Kıbrıs İlim), Other the only row without a country.
    UNION ALL SELECT '1095_institutions_country','institutions: 24 XN rows (23 active), Other the only NULL country',
      COALESCE((SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') = 'XN') = 24
           AND (SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') = 'XN' AND is_active) = 23
           AND (SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') IS NULL) = 1
           AND (SELECT (to_jsonb(institutions) ->> 'country') IS NULL FROM public.institutions
                 WHERE id = '00000000-0000-4000-b000-0000000000ff'), false)
    -- (2) RECIPROCITY: is_listed_student and get_student_list count the SAME enrolments —
    --     an active institution that is not Other. If they differ, somebody sees without
    --     being seen. Anchored to the join's code shape in BOTH bodies.
    UNION ALL SELECT '1095_institutions_country','is_listed_student + get_student_list share the active-and-not-Other institution join',
      COALESCE(pg_get_functiondef(to_regprocedure('public.is_listed_student(uuid)'))
                 LIKE '%JOIN institutions i ON i.id = e.institution_id AND i.is_active%AND i.id <> ''00000000-0000-4000-b000-0000000000ff''%'
           AND pg_get_functiondef(to_regprocedure('public.get_student_list(uuid,text,integer)'))
                 LIKE '%JOIN institutions i ON i.id = e.institution_id AND i.is_active%AND i.id <> ''00000000-0000-4000-b000-0000000000ff''%', false)
    -- ── 1096–1099 universities outside the TRNC (generated by scripts/gen-institution-seeds.mjs).
    --    Each count is the seed's own, and binds only once its file is in the ledger, so a
    --    seed applied before its siblings does not turn the others' rows red. A university
    --    added to or removed from a country later changes its count here, in the same commit.
    UNION ALL SELECT '20261096_institutions_seed_tr','institutions: TR holds exactly 202 rows once 20261096_institutions_seed_tr is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261096_institutions_seed_tr.sql')
      OR (SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') = 'TR') = 202
    UNION ALL SELECT '20261097_institutions_seed_cy','institutions: CY holds exactly 12 rows once 20261097_institutions_seed_cy is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261097_institutions_seed_cy.sql')
      OR (SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') = 'CY') = 12
    UNION ALL SELECT '20261098_institutions_seed_gb','institutions: GB holds exactly 151 rows once 20261098_institutions_seed_gb is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261098_institutions_seed_gb.sql')
      OR (SELECT count(*) FROM public.institutions WHERE (to_jsonb(institutions) ->> 'country') = 'GB') = 151
    -- 1099 is an UPDATE: no object to name. After it, the three countries are listed (a
    -- university may be deactivated later, so this asserts "some", not "all").
    UNION ALL SELECT '20261099_institutions_activate_intl','institutions: TR, CY and GB each have active rows once 1099 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261099_institutions_activate_intl.sql')
      OR (SELECT count(DISTINCT (to_jsonb(institutions) ->> 'country')) FROM public.institutions
           WHERE is_active AND (to_jsonb(institutions) ->> 'country') IN ('TR','CY','GB')) = 3
    -- 1101 is an UPDATE: the TRNC ASBÜ campus carries its campus name, and no TRNC row
    -- shares a name with a row of another country (the generator's allowance is empty).
    UNION ALL SELECT '20261101_institutions_asbu_campus_name','institutions: …0017 is "Ankara Sosyal Bilimler Üniversitesi KKTC Yerleşkesi" and no TRNC name repeats abroad once 1101 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261101_institutions_asbu_campus_name.sql')
      OR ((SELECT name FROM public.institutions WHERE id = '00000000-0000-4000-b000-000000000017')
            IS NOT DISTINCT FROM 'Ankara Sosyal Bilimler Üniversitesi KKTC Yerleşkesi'
          AND NOT EXISTS (SELECT 1 FROM public.institutions x JOIN public.institutions o ON lower(o.name) = lower(x.name)
                           WHERE (to_jsonb(x) ->> 'country') = 'XN' AND (to_jsonb(o) ->> 'country') IS DISTINCT FROM 'XN'))
    -- 1107 is an UPDATE: on 2026-10-13 Lefkoşa's roster names TUNA in UMUT ÖKSÜZ's place.
    UNION ALL SELECT '20261107_duty_2026_10_13_lefkosa_tuna','duty_list 2026-10-13: TUNA ECZANESİ in Lefkoşa, no UMUT ÖKSÜZ ECZANESİ, once 1107 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261107_duty_2026_10_13_lefkosa_tuna.sql')
      OR ((SELECT count(*) FROM public.duty_list WHERE duty_date = '2026-10-13' AND region = 'Lefkoşa' AND name = 'TUNA ECZANESİ') = 1
          AND NOT EXISTS (SELECT 1 FROM public.duty_list WHERE duty_date = '2026-10-13' AND name = 'UMUT ÖKSÜZ ECZANESİ'))
    -- 1114 is an UPDATE: on 2026-10-17 Lefkoşa's roster names HÜSEYİN SAKALLI in İSMET's place (KTEB notice 17.10.2026).
    UNION ALL SELECT '20261114_duty_2026_10_17_lefkosa_sakalli','duty_list 2026-10-17: HÜSEYİN (KERİM) SAKALLI in Lefkoşa, no İSMET ECZANESİ, once 1114 is applied',
      NOT EXISTS(SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261114_duty_2026_10_17_lefkosa_sakalli.sql')
      OR ((SELECT count(*) FROM public.duty_list WHERE duty_date = '2026-10-17' AND region = 'Lefkoşa'
            AND name IN ('HÜSEYİN SAKALLI ECZANESİ', 'HÜSEYİN KERİM SAKALLI ECZANESİ')) = 1
          AND NOT EXISTS (SELECT 1 FROM public.duty_list WHERE duty_date = '2026-10-17' AND name = 'İSMET ECZANESİ'))
    -- 20261141: duty_push_runs is service_role-only. RLS on, ZERO policies, no anon/authenticated privilege at table or column
    --     level (pg_attribute, so the token never names a column that does not exist yet), service_role keeps it (positive
    --     control), the 12 columns exist, and the outcome vocabulary and the ok+errors<=attempted rule are in force.
    UNION ALL SELECT '20261141_duty_push_runs','duty_push_runs: RLS on, 0 policies, no anon/authenticated privilege (table or column), service_role writes, its 12 columns exist, outcome CHECK carries duty_query_failed / profiles_query_failed / push_failed, counts CHECK',
      COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.duty_push_runs')), false)
      AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_push_runs') = 0
      AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.duty_push_runs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT has_table_privilege('authenticated', to_regclass('public.duty_push_runs'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped
                                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                                  OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')))
               AND has_table_privilege('service_role', to_regclass('public.duty_push_runs'), 'SELECT,INSERT,UPDATE,DELETE'), false)
      AND COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped
                      AND a.attname IN ('id','started_at','finished_at','duty_date','outcome','pharmacies','notified','notif_batches_failed','push_attempted','push_ok','push_errors','error_kinds')) = 12, false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%duty_query_failed%' AND pg_get_constraintdef(oid) LIKE '%push_failed%' AND pg_get_constraintdef(oid) LIKE '%profiles_query_failed%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_outcome_check'), false)
      AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%push_attempted%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_counts_check'), false)

  UNION ALL
  -- 20261142: duty_push_runs gains push_retries and the outcome 'partial'. Registered ahead of the apply; RED UNTIL IT RUNS.
  --     Its own facts only (one count, one owner): its 13 NAMED columns (20261251 added seven, so the table total of 13 is retired here and the 20-column total lives in the 20261251 token), the outcome CHECK carries partial, the push_retries
  --     CHECK exists, and access is unchanged (no anon/authenticated privilege on the table or ANY column, so the new one too).
  SELECT '20261142_duty_push_runs_partial_retries','duty_push_runs: its 13 named columns exist, outcome CHECK carries partial, push_retries >= 0 CHECK, no client privilege on any column',
    COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped
                AND a.attname IN ('id','started_at','finished_at','duty_date','outcome','pharmacies','notified','notif_batches_failed','push_attempted','push_ok','push_errors','error_kinds','push_retries')) = 13, false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%partial%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_outcome_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%push_retries%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_retries_check'), false)
    AND COALESCE(NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped
                              AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                                OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))), false)
  UNION ALL
  -- 20261251: duty push receipts. Registered ahead of the apply; RED UNTIL IT RUNS. Owns the table TOTAL (20 columns: 13 + 7 receipt columns) and the gate.
  --     Posture is unchanged (the 20261141 / 20261142 tokens keep RLS, zero policies and no client column privilege). Here: the 7 columns, the CHECKs,
  --     the comments that say what a receipt is NOT ("accepted by FCM/APNs, not shown on the phone"; ticket_ids is a secret 24 h lookup key),
  --     and the gate: STABLE SQL INVOKER, search_path empty, owner postgres, 15-minute wait, no EXECUTE for anon / authenticated.
  SELECT '20261251_duty_push_receipts','duty_push_runs: 20 columns, 4 receipt CHECKs, comments (not shown on the phone / secret key), duty_push_receipts_due STABLE SQL INVOKER search_path empty owner postgres, 15 min wait, not client-callable',
    COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped) = 20, false)
    AND COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attnum > 0 AND NOT a.attisdropped
                    AND a.attname IN ('ticket_ids','receipts_checked_at','receipt_tickets','receipt_ok','receipt_errors','receipt_missing','receipt_kinds')) = 7, false)
    AND COALESCE((SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs')
                    AND conname IN ('duty_push_runs_ticket_ids_check','duty_push_runs_receipt_counts_check','duty_push_runs_receipt_kinds_check','duty_push_runs_receipt_checked_check')) = 4, false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%10000%' AND pg_get_constraintdef(oid) LIKE '%finished_at IS NOT NULL%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_ticket_ids_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%receipt_ok + receipt_errors%' AND pg_get_constraintdef(oid) LIKE '%receipt_missing) = receipt_tickets%' FROM pg_constraint WHERE conrelid = to_regclass('public.duty_push_runs') AND conname = 'duty_push_runs_receipt_checked_check'), false)
    AND COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attname IN ('receipt_ok','receipt_errors')
                    AND col_description(a.attrelid, a.attnum) LIKE '%not shown on the phone%') = 2, false)
    AND COALESCE((SELECT col_description(a.attrelid, a.attnum) LIKE '%24 h lookup key%' AND col_description(a.attrelid, a.attnum) LIKE '%secret%' FROM pg_attribute a WHERE a.attrelid = to_regclass('public.duty_push_runs') AND a.attname = 'ticket_ids'), false)
    AND COALESCE((SELECT p.provolatile = 's' AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=""'] AND pg_get_userbyid(p.proowner) = 'postgres'
                         AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')
                         AND p.prosrc LIKE '%ticket_ids IS NOT NULL%' AND p.prosrc LIKE '%receipts_checked_at IS NULL%' AND p.prosrc LIKE '%interval ''15 minutes''%'
                    FROM pg_proc p WHERE p.oid = to_regprocedure('public.duty_push_receipts_due(timestamptz)')), false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.duty_push_receipts_due(timestamptz)'), 'EXECUTE')
             AND NOT has_function_privilege('authenticated', to_regprocedure('public.duty_push_receipts_due(timestamptz)'), 'EXECUTE')
             AND has_function_privilege('postgres', to_regprocedure('public.duty_push_receipts_due(timestamptz)'), 'EXECUTE'), false)
  UNION ALL
  -- 20261251: data_jobs row for the receipts job and the two label fixes (PR #649). Registered ahead of the apply; RED UNTIL IT RUNS.
  SELECT '20261251_duty_push_receipts','data_jobs: duty-push-receipts (cron_http, health, sort 35, not switchable); daily-health note 7 5 * * *; duyurular-paused-recheck note 9 6 * * 1',
    COALESCE((SELECT count(*) FROM public.data_jobs WHERE key = 'duty-push-receipts' AND runner = 'cron_http' AND kind = 'health'
                AND cron_jobnames = ARRAY['duty-push-receipts'] AND schedule_note IS NULL AND expected_every IS NULL AND NOT switchable AND sort = 35) = 1, false)
    AND COALESCE((SELECT schedule_note FROM public.data_jobs WHERE key = 'daily-health') = '7 5 * * *', false)
    AND COALESCE((SELECT schedule_note FROM public.data_jobs WHERE key = 'duyurular-paused-recheck') = '9 6 * * 1', false)
  UNION ALL
  -- 20261143: partner_booking_requests, the North Houses booking-request log. Registered ahead of the apply; RED UNTIL IT RUNS.
  --     Reached via to_regclass so a not-yet-applied table yields MISSING rows, not an aborted report. Four tokens, one question each.
  --     (1) POSTURE: RLS on; exactly 4 policies, 2 of them permissive; exactly 7 columns and NO identifier column (an absence no
  --         existence section can express).
  SELECT '20261143_partner_booking_requests','partner_booking_requests: RLS on, 2 permissive pbr_* policies, 7 columns, no identifier column',
    COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.partner_booking_requests')), false)
    -- the policy-name set is RETIRED by 20261271 (pbr_partner_off is the fifth policy, RESTRICTIVE; that token owns it)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND permissive = 'PERMISSIVE') = 2
    AND COALESCE((SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.partner_booking_requests') AND a.attnum > 0 AND NOT a.attisdropped) = 7, false)
    AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'partner_booking_requests'
          AND column_name IN ('user_id','device_id','session_id','install_id','ip','ip_address','name','full_name','phone','email','dedup_key'))
  --     (2) GRANTS (a GRANT creates no named object). anon: nothing, table or column. authenticated: INSERT on EXACTLY the five columns
  --         (so id and created_at are unforgeable), SELECT at table level (RLS gates it to admins), no UPDATE/DELETE/TRUNCATE/REFERENCES/
  --         TRIGGER. Positive control: authenticated CAN insert partner, so the denials are not scored on a dead table.
  UNION ALL SELECT '20261143_partner_booking_requests','partner_booking_requests grants: anon none; authenticated INSERT exactly (partner,apartment,check_in,check_out,guests) + SELECT only',
    COALESCE(NOT has_table_privilege('anon', to_regclass('public.partner_booking_requests'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.partner_booking_requests') AND a.attnum > 0 AND NOT a.attisdropped
                          AND has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))
         AND NOT has_table_privilege('authenticated', to_regclass('public.partner_booking_requests'), 'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.partner_booking_requests') AND a.attnum > 0 AND NOT a.attisdropped
                          AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'UPDATE,REFERENCES'))
         AND has_table_privilege('authenticated', to_regclass('public.partner_booking_requests'), 'SELECT')
         AND has_column_privilege('authenticated', to_regclass('public.partner_booking_requests'), 'partner', 'INSERT'), false)
    AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
          WHERE a.attrelid = to_regclass('public.partner_booking_requests') AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT'))
        IS NOT DISTINCT FROM 'apartment,check_in,check_out,guests,partner', false)
  --     (3) CONSTRAINT DEFINITIONS, by fragment (older majors render parentheses differently): the 7 apartment slugs EXACTLY (derived from
  --         the live definition), partner north_houses only, check_out > check_in, stay <= 90, guests >= 1 and <= 12.
  UNION ALL SELECT '20261143_partner_booking_requests','partner_booking_requests CHECK definitions: 7 apartment slugs exactly, partner north_houses, out > in, stay <= 90, guests 1..12',
    COALESCE((SELECT array_agg(m[1] ORDER BY m[1]) FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9-]+)''::text', 'g') AS m
               WHERE c.conrelid = to_regclass('public.partner_booking_requests') AND c.conname = 'partner_booking_requests_apartment_check')
        IS NOT DISTINCT FROM ARRAY['lefkosa-gunluk-kiralik-daire-2-yatak-odali','lefkosa-gunluk-kiralik-daire-iki-yatak-odali','lefkosa-gunluk-kiralik-studio-daire','lefkosa-gunluk-kiralik-studio-daire-dereboyu','north-houses-aladag-sk-kucuk-kaymakli-lefkosa','yasemin-2plus1','yasemin-2plus1-plus'], false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%''north_houses''::text%' AND pg_get_constraintdef(oid) NOT LIKE '% OR %'
                    FROM pg_constraint WHERE conrelid = to_regclass('public.partner_booking_requests') AND conname = 'partner_booking_requests_partner_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%check_out > check_in%' FROM pg_constraint WHERE conrelid = to_regclass('public.partner_booking_requests') AND conname = 'partner_booking_requests_dates_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%check_out - check_in%' AND pg_get_constraintdef(oid) LIKE '%<= 90%'
                    FROM pg_constraint WHERE conrelid = to_regclass('public.partner_booking_requests') AND conname = 'partner_booking_requests_stay_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%guests >= 1%' AND pg_get_constraintdef(oid) LIKE '%guests <= 12%'
                    FROM pg_constraint WHERE conrelid = to_regclass('public.partner_booking_requests') AND conname = 'partner_booking_requests_guests_check'), false)
  --     (4) POLICY BODIES (Q3 counts policies, it cannot see what one says): insert is authenticated-only with the partner/date/guest
  --         bounds (partner, apartment, order, stay, guests; NO date-vs-today rule) in its WITH CHECK; select is admin-only via is_admin(); update and delete are RESTRICTIVE USING (false). Each
  --         negative is paired with its positive (the insert policy exists and reaches authenticated; the admin read exists).
  UNION ALL SELECT '20261143_partner_booking_requests','partner_booking_requests policy bodies: insert authenticated-only + bounds, select admin-only, update/delete restrictive false',
    COALESCE((SELECT roles::text = '{authenticated}' AND with_check LIKE '%north_houses%' AND with_check LIKE '%check_out > check_in%'
                     AND with_check LIKE '%<= 90%' AND with_check LIKE '%guests >= 1%' AND with_check LIKE '%guests <= 12%'
                     AND with_check LIKE '%yasemin-2plus1%' AND with_check LIKE '%north-houses-aladag-sk-kucuk-kaymakli-lefkosa%' AND with_check NOT LIKE '%CURRENT_DATE%'
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_insert_authenticated' AND cmd = 'INSERT' AND permissive = 'PERMISSIVE'), false)
    AND COALESCE((SELECT roles::text = '{authenticated}' AND qual LIKE '%is_admin()%'
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_select_admin' AND cmd = 'SELECT' AND permissive = 'PERMISSIVE'), false)
    AND COALESCE((SELECT qual = 'false' AND with_check = 'false'
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_no_update' AND cmd = 'UPDATE' AND permissive = 'RESTRICTIVE'), false)
    AND COALESCE((SELECT qual = 'false'
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_no_delete' AND cmd = 'DELETE' AND permissive = 'RESTRICTIVE'), false)
  -- 20261148: the retention is a 12-month cutoff in the function body and is stated in the table comment (neither names an object).
  UNION ALL SELECT '20261148_partner_booking_requests_retention','purge_partner_booking_requests: deletes created_at < now() - interval ''12 months''; table comment states the 12-month retention',
    COALESCE(pg_get_functiondef(to_regprocedure('public.purge_partner_booking_requests()')) LIKE '%DELETE FROM public.partner_booking_requests WHERE created_at < v_cut%'
         AND pg_get_functiondef(to_regprocedure('public.purge_partner_booking_requests()')) LIKE '%v_cut timestamptz := now() - interval ''12 months''%', false)
    AND COALESCE(obj_description(to_regclass('public.partner_booking_requests'), 'pg_class') LIKE '%12 months%', false)
  -- 20261163: oli_messages, the Ask Oli chat history. Registered ahead of the apply; RED UNTIL IT RUNS.
  --   Own rows only for a signed-in non-guest (select/insert/delete), nobody updates, NO admin read; user_id comes from
  --   DEFAULT auth.uid() and is outside the INSERT grant; 90-day purge; 40-rows-per-10-minutes guard.
  UNION ALL SELECT '20261163_oli_messages','oli_messages: RLS on, exactly the 4 oli_* policies (3 permissive, each own-rows + non-guest), 6 columns, user_id cascades with auth.users',
    COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.oli_messages')), false)
    AND COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oli_messages')
        IS NOT DISTINCT FROM ARRAY['oli_delete_own','oli_insert_own','oli_no_update','oli_select_own'], false)
    AND COALESCE((SELECT bool_and((coalesce(qual,'') || coalesce(with_check,'')) LIKE '%auth.uid()%'
                              AND (coalesce(qual,'') || coalesce(with_check,'')) LIKE '%is_anonymous_session()%')
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oli_messages' AND permissive = 'PERMISSIVE'), false)
    AND COALESCE((SELECT NOT bool_or(upper(coalesce(qual,'') || ' ' || coalesce(with_check,'')) LIKE '% OR %')
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oli_messages' AND permissive = 'PERMISSIVE'), false)
    AND COALESCE((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'oli_messages' AND permissive = 'PERMISSIVE') = 3, false)
    AND COALESCE((SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'oli_messages') = 6, false)
    AND COALESCE((SELECT confdeltype = 'c' FROM pg_constraint WHERE conrelid = to_regclass('public.oli_messages') AND conname = 'oli_messages_user_id_fkey'), false)
  UNION ALL SELECT '20261163_oli_messages','oli_messages grants: anon none; authenticated SELECT + DELETE + INSERT exactly (body,payload,role), no UPDATE',
    COALESCE((SELECT NOT bool_or(has_table_privilege('anon', to_regclass('public.oli_messages'), x))
                FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) x), false)
    AND COALESCE(has_table_privilege('authenticated', to_regclass('public.oli_messages'), 'SELECT')
             AND has_table_privilege('authenticated', to_regclass('public.oli_messages'), 'DELETE')
             AND NOT has_table_privilege('authenticated', to_regclass('public.oli_messages'), 'UPDATE'), false)
    AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                   WHERE a.attrelid = to_regclass('public.oli_messages') AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT')) = 'body,payload,role', false)
  UNION ALL SELECT '20261163_oli_messages','purge_oli_messages + oli_messages_rate_guard: not client-callable; purge deletes created_at < now() - interval ''90 days''; guard locks per user and refuses at 40 rows per 10 minutes or 400 per 24 hours, as an ENABLED BEFORE INSERT trigger; table comment states 90 days',
    COALESCE((SELECT bool_and(NOT has_function_privilege('authenticated', f, 'EXECUTE') AND NOT has_function_privilege('anon', f, 'EXECUTE'))
                FROM unnest(ARRAY[to_regprocedure('public.purge_oli_messages()'), to_regprocedure('public.oli_messages_rate_guard()')]) f), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.purge_oli_messages()')) LIKE '%DELETE FROM public.oli_messages WHERE created_at < v_cut%'
         AND pg_get_functiondef(to_regprocedure('public.purge_oli_messages()')) LIKE '%v_cut timestamptz := now() - interval ''90 days''%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.oli_messages_rate_guard()')) LIKE '%interval ''10 minutes'') >= 40%'
         AND pg_get_functiondef(to_regprocedure('public.oli_messages_rate_guard()')) LIKE '%interval ''24 hours'') >= 400%'
         AND pg_get_functiondef(to_regprocedure('public.oli_messages_rate_guard()')) LIKE '%pg_advisory_xact_lock(%', false)
    AND COALESCE((SELECT count(*) = 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.oli_messages') AND NOT tgisinternal
                    AND tgenabled <> 'D' AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT ON public.oli_messages FOR EACH ROW EXECUTE FUNCTION %oli_messages_rate_guard()%'), false)
    AND COALESCE(obj_description(to_regclass('public.oli_messages'), 'pg_class') LIKE '%90 days%', false)
  -- 20261164: the one SQL home of ADULT_AGE. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261164_shared_adult_age','private.is_adult_on: IMMUTABLE, carries 18 years and the NULL guards, no client or PUBLIC EXECUTE',
    COALESCE((SELECT p.provolatile = 'i'
                 AND p.prosrc LIKE '%p_dob <= (p_today - interval ''18 years'')::date%'
                 AND p.prosrc LIKE '%p_dob IS NOT NULL AND p_today IS NOT NULL%'
               FROM pg_proc p WHERE p.oid = to_regprocedure('private.is_adult_on(date,date)')), false)
    AND COALESCE((SELECT NOT has_function_privilege('anon', to_regprocedure('private.is_adult_on(date,date)'), 'EXECUTE')
                     AND NOT has_function_privilege('authenticated', to_regprocedure('private.is_adult_on(date,date)'), 'EXECUTE')), false)
    AND COALESCE((SELECT NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                      WHERE p.oid = to_regprocedure('private.is_adult_on(date,date)') AND a.grantee = 0)), false)
  -- 20261165: Araçlar listings. Registered ahead of the apply; RED UNTIL IT RUNS.
  --   Public read = active, unexpired, dealer/source live; photoless and reported rows hidden by RESTRICTIVE policies;
  --   preview reads only unpublished dealers/sources (20261120 contract); private posting through the guard.
  UNION ALL SELECT '20261165_vehicles','Araçlar policy sets: vehicle_sources 3, vehicle_images 5 (the dealers and vehicles counts and the vehicles RESTRICTIVE name set are RETIRED by 20261271, which owns them; vehicles 36 columns once 20261255 is applied); directory tables SELECT-only; preview policies paired with NOT is_active; vehicles has 34 columns',
    COALESCE((SELECT count(*) = 3 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicle_sources' AND cmd = 'SELECT'), false)
    AND COALESCE((SELECT count(*) = 0 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('vehicle_sources','dealers') AND cmd <> 'SELECT'), false)
    -- dealers / vehicles policy counts and the vehicles RESTRICTIVE name set RETIRED by 20261271 (partner_off_hide is one more of each; that token owns the hide policies; the apply prints and checks the full sets)
    AND COALESCE((SELECT count(*) = 5 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicle_images'), false)
    AND COALESCE((SELECT bool_and(cmd = 'SELECT' AND qual LIKE '%NOT %is_active%') FROM pg_policies
                   WHERE schemaname = 'public' AND tablename IN ('vehicle_sources','dealers','vehicles','vehicle_images')
                     AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%is_previewer%'), false)
    AND COALESCE((SELECT qual LIKE '%''active''%' AND qual LIKE '%expires_at > now()%' AND qual LIKE '%d.is_active%' AND qual LIKE '%s.is_active%'
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_select_public'), false)
    AND COALESCE((SELECT bool_and(relrowsecurity) FROM pg_class
                   WHERE oid IN (to_regclass('public.vehicle_sources'), to_regclass('public.dealers'), to_regclass('public.vehicles'), to_regclass('public.vehicle_images'))), false)
    AND COALESCE((SELECT count(*) = 34 + (CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261255_rental_firms.sql') THEN 2 ELSE 0 END) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vehicles'), false)
  UNION ALL SELECT '20261165_vehicles','Araçlar grants: anon reads only; authenticated INSERTs exactly the 18 listing fields, no DELETE on vehicles; no client write on dealers/sources; is_active DEFAULT false on both',
    COALESCE((SELECT NOT bool_or(has_table_privilege('anon', t, x)) FROM unnest(ARRAY[to_regclass('public.vehicle_sources'), to_regclass('public.dealers'),
               to_regclass('public.vehicles'), to_regclass('public.vehicle_images')]) t, unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) x), false)
    AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                   WHERE a.attrelid = to_regclass('public.vehicles') AND a.attnum > 0 AND NOT a.attisdropped
                     AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT'))
                 = 'area,body_type,colour,contact_phone,currency,description,fuel,gearbox,intent,km,make,model,price,price_per_day,region,steering,whatsapp,year', false)
    AND COALESCE(NOT has_table_privilege('authenticated', to_regclass('public.vehicles'), 'DELETE'), false)
    AND COALESCE((SELECT NOT bool_or(has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE')) FROM pg_attribute a
                   WHERE a.attrelid IN (to_regclass('public.vehicle_sources'), to_regclass('public.dealers')) AND a.attnum > 0 AND NOT a.attisdropped), false)
    AND COALESCE((SELECT bool_and(column_default = 'false') FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name IN ('dealers','vehicle_sources') AND column_name = 'is_active'), false)
  UNION ALL SELECT '20261165_vehicles','vehicles_guard: INVOKER (branches on current_user), refuses NO_DOB/UNDER_18/UGC_BANNED via the poster check, caps at 3 under a per-user lock, edits go back to pending; renew/expire/guards not anon-callable',
    COALESCE((SELECT NOT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.vehicles_guard()')), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.vehicles_guard()')) LIKE '%current_user NOT IN (''anon'', ''authenticated'')%'
             AND pg_get_functiondef(to_regprocedure('public.vehicles_guard()')) LIKE '%private.vehicle_poster_refusal()%'
             AND pg_get_functiondef(to_regprocedure('public.vehicles_guard()')) LIKE '%my_open_vehicle_count() >= 3%'
             AND pg_get_functiondef(to_regprocedure('public.vehicles_guard()')) LIKE '%pg_advisory_xact_lock(%'
             AND pg_get_functiondef(to_regprocedure('public.vehicles_guard()')) LIKE '%NEW.status := ''pending''%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.vehicle_poster_refusal()')) LIKE '%private.is_adult_on(p.date_of_birth%'
             AND pg_get_functiondef(to_regprocedure('private.vehicle_poster_refusal()')) LIKE '%UGC_BANNED%', false)
    AND COALESCE((SELECT bool_and(NOT has_function_privilege('anon', f, 'EXECUTE')) FROM unnest(ARRAY[to_regprocedure('public.renew_vehicle(uuid)'),
               to_regprocedure('public.expire_vehicles()'), to_regprocedure('public.vehicles_guard()'), to_regprocedure('public.vehicle_images_guard()'),
               to_regprocedure('private.vehicle_poster_refusal()'), to_regprocedure('private.my_open_vehicle_count()')]) f), false)
    AND COALESCE(NOT has_function_privilege('authenticated', to_regprocedure('public.expire_vehicles()'), 'EXECUTE'), false)
    AND COALESCE((SELECT count(*) = 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.vehicles') AND tgname = 'vehicles_guard' AND tgenabled <> 'D'), false)
    AND COALESCE((SELECT count(*) = 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.vehicle_images') AND tgname = 'vehicle_images_guard' AND tgenabled <> 'D'), false)
  -- 20261182 dropped vehicle_images_upload (photos go through the vehicle-photo function), so 3 → 2 and the upload
  -- clause moved to the 20261182 token. RED UNTIL 20261182 RUNS.
  UNION ALL SELECT '20261165_vehicles','bucket vehicle-images: public, 5 MB, jpeg/png/webp; exactly 2 vehicle_images_* storage policies (select, delete; no UPDATE), each guest-guarded and tied to the caller''s listing',
    COALESCE((SELECT public AND file_size_limit = 5242880 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']
                FROM storage.buckets WHERE id = 'vehicle-images'), false)
    AND COALESCE((SELECT count(*) = 2 AND NOT bool_or(cmd = 'UPDATE')
                         AND bool_and(coalesce(qual,'') || coalesce(with_check,'') LIKE '%my_vehicle_status(%'
                                  AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%is_anonymous_session()%')
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%vehicle-images%'), false)
  -- 20261182: no client can write the bucket at all; the vehicle-photo function (service key, strips Exif) is the only writer.
  UNION ALL SELECT '20261182_vehicle_photos_via_function','vehicle-images: no client INSERT / UPDATE / ALL storage policy (photos only via the vehicle-photo function); the vehicle_images row policy is kept',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('INSERT', 'UPDATE', 'ALL')
                 AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%vehicle-images%')
    AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicle_images' AND policyname = 'vehicle_images_insert_own'
                 AND with_check LIKE '%''pending''%')
  -- 20261186: dealer stock imports. RED UNTIL 20261186 RUNS.
  UNION ALL SELECT '20261186_vehicles_dealer_import','dealers: clients read every column but consent_date / consent_note; one car per (dealer, reference); body_type allows minibus',
    COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
               WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped
                 AND NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')) = 'consent_date,consent_note', false)
    AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a
                   WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped
                     AND NOT has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')) = 'consent_date,consent_note', false)
    AND COALESCE((SELECT indexdef LIKE 'CREATE UNIQUE INDEX%(dealer_id, external_id)%source = ''dealer''%external_id IS NOT NULL%'
                    FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'vehicles_dealer_external_key'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%''minibus''%' AND pg_get_constraintdef(oid) LIKE '%''minivan''%'
                    FROM pg_constraint WHERE conrelid = to_regclass('public.vehicles') AND conname = 'vehicles_body_type_check'), false)
  -- 20261188: dealer photos are staged in a private bucket only admins can write. RED UNTIL 20261188 RUNS.
  UNION ALL SELECT '20261188_dealer_intake_bucket','bucket dealer-intake: private, 5 MB, jpeg/png/webp; exactly insert + select + delete policies, each authenticated-only, admin-only and guest-guarded; insert enforces the path shape; no UPDATE',
    COALESCE((SELECT NOT public AND file_size_limit = 5242880 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']
                FROM storage.buckets WHERE id = 'dealer-intake'), false)
    AND COALESCE((SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) = 'dealer_intake_delete:DELETE,dealer_intake_insert:INSERT,dealer_intake_select:SELECT'
                         AND bool_and(roles = ARRAY['authenticated']::name[]
                                  AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%is_admin()%'
                                  AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%is_anonymous_session()%')
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%dealer-intake%'), false)
    AND COALESCE((SELECT with_check LIKE '%name ~ %' FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'dealer_intake_insert'), false)
  -- 20261189: a partner may leave a field empty; a private seller may not. RED UNTIL 20261189 RUNS.
  UNION ALL SELECT '20261189_vehicles_partner_empty_fields','vehicles: only id, intent, source, make, model, status and the two timestamps are NOT NULL; private rows require the nine spec columns and their own price; a sale never carries a daily price',
    COALESCE((SELECT string_agg(attname, ',' ORDER BY attname) FROM pg_attribute
               WHERE attrelid = to_regclass('public.vehicles') AND attnum > 0 AND NOT attisdropped AND attnotnull)
             = 'created_at,id,intent,make,model,source,status,updated_at', false)
    AND COALESCE((SELECT bool_and(pg_get_constraintdef(c.oid) LIKE '%' || x || ' IS NOT NULL%') AND bool_and(pg_get_constraintdef(c.oid) LIKE '%private%')
                    FROM pg_constraint c, unnest(ARRAY['km','year','fuel','gearbox','body_type','colour','steering','currency','region']) x
                   WHERE c.conrelid = to_regclass('public.vehicles') AND c.conname = 'vehicles_private_required_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%price_per_day IS NULL%' AND pg_get_constraintdef(oid) LIKE '%price IS NULL%'
                         AND (length(pg_get_constraintdef(oid)) - length(replace(pg_get_constraintdef(oid), 'private', ''))) / 7 = 2
                    FROM pg_constraint WHERE conrelid = to_regclass('public.vehicles') AND conname = 'vehicles_price_check'), false)
  -- 20261254: Araç Kiralama rental-only RLS. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261254_rental_only','vehicles_rental_only (SELECT RESTRICTIVE: rent and not private, or owner, or admin), dealers_rental_only (SELECT RESTRICTIVE: rental company or admin), vehicles_private_posting_paused (INSERT RESTRICTIVE anon + authenticated, WITH CHECK false); (the vehicles 11 / dealers 4 counts are RETIRED by 20261271)',
    COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] = ARRAY['public']::text[] AND qual LIKE '%''rent''%' AND qual LIKE '%private%' AND qual LIKE '%owner_id%' AND qual LIKE '%is_admin()%' AND with_check IS NULL
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_rental_only'), false)
    AND COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] = ARRAY['public']::text[] AND qual LIKE '%is_rental_company%' AND qual LIKE '%is_admin()%' AND with_check IS NULL
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers' AND policyname = 'dealers_rental_only'), false)
    AND COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND with_check = 'false' AND qual IS NULL
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_private_posting_paused'), false)
  -- 20261255: Araç Kiralama rental firms. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261255_rental_firms','dealers: the 14 firm columns, profile_i18n NOT NULL DEFAULT {}, sort_rank DEFAULT 100, is_founding / is_demo DEFAULT false, is_active still DEFAULT false, dealers_demo_never_active, clients read every column but the two consent ones and write none; vehicles.seats / season_rates readable, not writable',
    COALESCE((SELECT count(*) = 14 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'dealers'
                 AND column_name IN ('profile_i18n','airport_delivery','airport_fee','desk_languages','min_days','min_age','min_licence_years','deposit_amount','excess_amount','currency','payment_methods','sort_rank','is_founding','is_demo')), false)
    AND COALESCE((SELECT string_agg(column_name || '=' || column_default, ',' ORDER BY column_name) FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'dealers' AND column_name IN ('profile_i18n','sort_rank','is_founding','is_demo','is_active'))
                 = 'is_active=false,is_demo=false,is_founding=false,profile_i18n=''{}''::jsonb,sort_rank=100', false)
    AND COALESCE((SELECT bool_and(is_nullable = 'NO') FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'dealers' AND column_name IN ('profile_i18n','sort_rank','is_founding','is_demo')), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%is_demo%' AND pg_get_constraintdef(oid) LIKE '%is_active%' FROM pg_constraint WHERE conrelid = to_regclass('public.dealers') AND conname = 'dealers_demo_never_active'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%rental_profile_i18n_valid(profile_i18n)%' FROM pg_constraint WHERE conrelid = to_regclass('public.dealers') AND conname = 'dealers_profile_i18n_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%rental_desk_languages_valid(desk_languages)%' FROM pg_constraint WHERE conrelid = to_regclass('public.dealers') AND conname = 'dealers_desk_languages_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%rental_season_rates_valid(season_rates)%' FROM pg_constraint WHERE conrelid = to_regclass('public.vehicles') AND conname = 'vehicles_season_rates_check'), false)
    AND COALESCE((SELECT string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped
                     AND NOT has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT')) = 'consent_date,consent_note', false)
    AND COALESCE((SELECT NOT bool_or(has_column_privilege('anon', a.attrelid, a.attnum, 'INSERT,UPDATE') OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'INSERT,UPDATE'))
                    FROM pg_attribute a WHERE a.attrelid = to_regclass('public.dealers') AND a.attnum > 0 AND NOT a.attisdropped), false)
    AND COALESCE(has_column_privilege('anon', to_regclass('public.vehicles'), 'seats', 'SELECT') AND has_column_privilege('anon', to_regclass('public.vehicles'), 'season_rates', 'SELECT')
             AND NOT has_column_privilege('authenticated', to_regclass('public.vehicles'), 'seats', 'INSERT,UPDATE') AND NOT has_column_privilege('authenticated', to_regclass('public.vehicles'), 'season_rates', 'INSERT,UPDATE'), false)
  UNION ALL SELECT '20261255_rental_firms','private.rental_firm_ops + its sequence: RLS on, 0 policies, no privilege for anon / authenticated / PUBLIC (table, columns, sequence); partner_no UNIQUE; kind a/b/c; approval draft/shown/approved/withdrawn; write-once guard on listing_start_date and partner_no',
    to_regclass('private.rental_firm_ops') IS NOT NULL
    AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_firm_ops')), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'rental_firm_ops') = 0
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), 0])) FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.rental_firm_ops')), false)
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), 0])) FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('s'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.rental_partner_no_seq')), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), 0])) FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL), false)
    AND COALESCE((SELECT count(*) = 1 FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_partner_no_key' AND contype = 'u'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%''a''%' AND pg_get_constraintdef(oid) LIKE '%''b''%' AND pg_get_constraintdef(oid) LIKE '%''c''%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_kind_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%''draft''%' AND pg_get_constraintdef(oid) LIKE '%''shown''%' AND pg_get_constraintdef(oid) LIKE '%''approved''%' AND pg_get_constraintdef(oid) LIKE '%''withdrawn''%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_approval_check'), false)
    AND COALESCE((SELECT pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE ON private.rental_firm_ops FOR EACH ROW EXECUTE FUNCTION private.rental_firm_ops_guard()%'
                    FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_firm_ops') AND tgname = 'rental_firm_ops_guard' AND NOT tgisinternal AND tgenabled <> 'D'), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%LISTING_START_WRITE_ONCE%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%PARTNER_NO_WRITE_ONCE%', false)
  UNION ALL SELECT '20261255_rental_firms','the six admin_rental_* functions: DEFINER, owner postgres, search_path empty, EXECUTE authenticated only, the admin + not-a-guest gate first; set_live is the only function that can set is_active true (set_approval only ever sets it false) and carries NOT_APPROVED / IS_DEMO / NO_CONTACT / NO_CARS; none of the other four stamps listing_start_date (the stamp in set_live is owned by 20261256); rental_partner_dealer service_role only; the CHECK helpers and private helpers have no anon / PUBLIC EXECUTE',
    COALESCE((SELECT bool_and(to_regprocedure(f) IS NOT NULL
                AND (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f))
                AND has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
                AND NOT has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
                AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0)
                AND pg_get_functiondef(to_regprocedure(f)) LIKE '%IF NOT public.is_admin() OR public.is_anonymous_session() THEN%'
                AND (pg_get_functiondef(to_regprocedure(f)) NOT LIKE '%SET is_active%' OR f IN ('public.admin_rental_set_live(uuid,boolean)', 'public.admin_rental_set_approval(uuid,text)')))
                FROM unnest(ARRAY['public.admin_rental_firms()','public.admin_rental_upsert_firm(jsonb)','public.admin_rental_upsert_car(jsonb)','public.admin_rental_remove_car(uuid)',
                                  'public.admin_rental_set_approval(uuid,text)','public.admin_rental_set_live(uuid,boolean)']) f), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%SET is_active = p_live%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%NOT_APPROVED%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%IS_DEMO%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%NO_CONTACT%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%NO_CARS%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_rental_set_approval(uuid,text)')) LIKE '%SET is_active = false%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_approval(uuid,text)')) NOT LIKE '%is_active = true%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_rental_upsert_firm(jsonb)')) NOT LIKE '%is_active =%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_upsert_firm(jsonb)')) LIKE '%UNKNOWN_FIELD%', false)
    -- ► 20261256 REPLACED set_live, which now stamps listing_start_date after the section launch: that half is OWNED by the 20261256_rental_billing token (one count, one owner). The other four stay here.
    AND COALESCE(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['public.admin_rental_upsert_firm(jsonb)','public.admin_rental_upsert_car(jsonb)','public.admin_rental_set_approval(uuid,text)','public.admin_rental_remove_car(uuid)']) f
                              WHERE pg_get_functiondef(to_regprocedure(f)) LIKE '%listing_start_date%'), false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
             AND NOT has_function_privilege('authenticated', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
             AND has_function_privilege('service_role', to_regprocedure('public.rental_partner_dealer(integer)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_partner_dealer(integer)') AND a.grantee = 0), false)
    AND COALESCE((SELECT bool_and(NOT has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
                  AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0))
                  FROM unnest(ARRAY['public.rental_profile_i18n_valid(jsonb)','public.rental_desk_languages_valid(text[])','private.rental_firm_ops_guard()','private.rental_json_text_array(jsonb)','private.rental_ops_ensure(uuid)']) f), false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.rental_season_rates_valid(jsonb)'), 'EXECUTE')
             AND has_function_privilege('authenticated', to_regprocedure('public.rental_season_rates_valid(jsonb)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_season_rates_valid(jsonb)') AND a.grantee = 0), false)
  UNION ALL SELECT '20261255_rental_firms','contact_events action vocabulary is exactly the 16-action set (13 + page_view, request_whatsapp, qr_scan), with vehicle_id uuid NULL insertable by anon + authenticated (created_at by neither), vehicle_id only on cars, no FK, exactly 5 policies, ce_cars_live_only RESTRICTIVE INSERT (preview excluded, no qr_scan, countable firm); rental_firm_countable DEFINER, anon + authenticated, not PUBLIC',
    COALESCE((SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
                FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
               WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_action_check')
             IS NOT DISTINCT FROM ARRAY['book','call','call_secondary','email','facebook','instagram','maps','menu','order_website','order_whatsapp','page_view','qr_scan','request_whatsapp','route_complete','website','whatsapp'], false)
    AND COALESCE((SELECT a.atttypid = 'uuid'::regtype AND NOT a.attnotnull FROM pg_attribute a WHERE a.attrelid = to_regclass('public.contact_events') AND a.attname = 'vehicle_id' AND NOT a.attisdropped), false)
    AND COALESCE(has_column_privilege('anon', to_regclass('public.contact_events'), 'vehicle_id', 'INSERT') AND has_column_privilege('authenticated', to_regclass('public.contact_events'), 'vehicle_id', 'INSERT')
             AND NOT has_column_privilege('anon', to_regclass('public.contact_events'), 'created_at', 'INSERT') AND NOT has_column_privilege('authenticated', to_regclass('public.contact_events'), 'created_at', 'INSERT'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%vehicle_id IS NULL%' AND pg_get_constraintdef(oid) LIKE '%''cars''%' AND convalidated FROM pg_constraint WHERE conrelid = to_regclass('public.contact_events') AND conname = 'contact_events_vehicle_id_check'), false)
    AND COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events')
                 IS NOT DISTINCT FROM ARRAY['ce_cars_live_only','ce_insert_public','ce_no_delete','ce_no_update','ce_select_admin'], false)
    AND COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND roles::text[] = ARRAY['anon','authenticated']::text[] AND qual IS NULL
                         AND with_check LIKE '%NOT%is_previewer()%' AND with_check LIKE '%page_view%' AND with_check LIKE '%request_whatsapp%'
                         AND with_check LIKE '%rental_firm_countable(entity_id, vehicle_id)%' AND with_check NOT LIKE '%qr_scan%'
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events' AND policyname = 'ce_cars_live_only'), false)
    AND COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                         AND p.prosrc LIKE '%d.is_active%' AND p.prosrc LIKE '%d.is_rental_company%' AND p.prosrc LIKE '%NOT d.is_demo%' AND p.prosrc LIKE '%v.dealer_id = d.id%'
                    FROM pg_proc p WHERE p.oid = to_regprocedure('private.rental_firm_countable(uuid,uuid)')), false)
    AND COALESCE(has_function_privilege('anon', to_regprocedure('private.rental_firm_countable(uuid,uuid)'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('private.rental_firm_countable(uuid,uuid)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_firm_countable(uuid,uuid)') AND a.grantee = 0), false)
  -- The 1120 reuse contract, re-owned here (Berke, answer 7, 2026-12-03): ONE count, ONE owner. is_previewer() appears in exactly nine policies: the eight SELECT
  -- policies, each paired with an unpublished condition (is_active, or status = 'staged' on places), and exactly one INSERT policy, ce_cars_live_only, which uses it
  -- NEGATED so ADA Preview taps are never counted. Any tenth policy, or a ninth that is not that one, turns this red. (The 1120 row is superseded once 20261255 is applied.)
  UNION ALL SELECT '20261255_rental_firms','is_previewer() reuse contract: exactly 9 policies use it, 8 SELECT policies paired with an unpublished condition + the one INSERT exception ce_cars_live_only (NOT is_previewer(), restrictive); the 1120 row is retired',
    COALESCE((SELECT count(*) FROM pg_policies WHERE coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%') = 9
         AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE (coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%')
                           AND NOT ((cmd = 'SELECT' AND with_check IS NULL AND (qual LIKE '%is_active%' OR (tablename = 'places' AND qual LIKE '%''staged''%')))
                                    OR (policyname = 'ce_cars_live_only' AND tablename = 'contact_events' AND cmd = 'INSERT' AND permissive = 'RESTRICTIVE' AND qual IS NULL AND with_check LIKE '%NOT%is_previewer()%')))
         AND (SELECT count(*) FROM pg_policies WHERE cmd = 'INSERT' AND (coalesce(qual, '') LIKE '%is_previewer()%' OR coalesce(with_check, '') LIKE '%is_previewer()%')) = 1, false)
  UNION ALL SELECT '20261165_vehicles','vehicles.owner_id is readable by no client; my_vehicles() is the owner''s path (authenticated only)',
    COALESCE(NOT has_column_privilege('anon', to_regclass('public.vehicles'), 'owner_id', 'SELECT')
         AND NOT has_column_privilege('authenticated', to_regclass('public.vehicles'), 'owner_id', 'SELECT')
         AND has_column_privilege('anon', to_regclass('public.vehicles'), 'contact_phone', 'SELECT'), false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.my_vehicles()'), 'EXECUTE')
             AND has_function_privilege('authenticated', to_regprocedure('public.my_vehicles()'), 'EXECUTE'), false)
  -- Every SECURITY DEFINER function that writes or reads vehicles skips the client rules in vehicles_guard (it runs as
  -- postgres). The set is pinned so a new one is a reviewed decision, not an accident (security review 2026-11-07, N1).
  -- 20261181 made admin_content_author the sixth (it reads owner_id behind is_admin()). RED UNTIL 20261181 RUNS.
  -- 20261270 / 20261271 / 20261272 (admin redesign slice 0) add three reviewed members: admin_user_card (reads vehicles.owner_id behind the
  -- admin gate, for the reports-against count), admin_partner_listings (lists a dealer's cars behind the admin gate) and admin_moderate_report
  -- (hides / restores a reported car and names its owner behind the admin gate). Each is registered by its own H token; they join this pin
  -- once 20261272 is applied (the slice applies in one run). Compared as sorted sets, so the order of the array literal does not matter.
  UNION ALL SELECT '20261165_vehicles','the SECURITY DEFINER functions that touch vehicles are exactly the six reviewed ones (eleven once 20261255 adds the rental admin functions and rental_firm_countable; fourteen once 20261272 adds the three admin slice-0 readers / movers)',
    COALESCE((SELECT array_agg(n.nspname || '.' || p.proname ORDER BY n.nspname || '.' || p.proname)
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE p.prosecdef AND n.nspname IN ('public', 'private') AND p.prosrc ~* '\mvehicles\M')
      IS NOT DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(
        (CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261255_rental_firms.sql')
          THEN ARRAY['private.my_open_vehicle_count','private.my_vehicle_status','private.rental_firm_countable','public.admin_content_author',
                     'public.admin_rental_firms','public.admin_rental_remove_car','public.admin_rental_set_live','public.admin_rental_upsert_car',
                     'public.auto_hide_reported_content','public.my_vehicles','public.renew_vehicle']
          ELSE ARRAY['private.my_open_vehicle_count','private.my_vehicle_status','public.admin_content_author',
                     'public.auto_hide_reported_content','public.my_vehicles','public.renew_vehicle'] END)
        || (CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261272_admin_search_moderation.sql')
          THEN ARRAY['public.admin_moderate_report','public.admin_partner_listings','public.admin_user_card']
          ELSE ARRAY[]::text[] END)) AS x), false)
  -- 20261256: Araç Kiralama Slice 2 (1/3): section launch date, listing start stamp, billing view, promoted. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261256_rental_billing','private.rental_settings: exactly one row, RLS on, 0 policies, no privilege for anon / authenticated / service_role / PUBLIC (table + columns); rental_firm_ops gained promoted (NOT NULL DEFAULT false), promoted_since, free_reminder_sent_at and still has no client privilege; promoted_check ties them; private.rental_today reads Asia/Famagusta (never Europe/Istanbul), no client EXECUTE',
    to_regclass('private.rental_settings') IS NOT NULL
    AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_settings')), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename IN ('rental_settings', 'rental_firm_ops')) = 0
    AND COALESCE((SELECT count(*) = 1 FROM private.rental_settings), false)
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.rental_settings')), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_settings') AND a.attacl IS NOT NULL), false)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('private.rental_settings'), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass('private.rental_settings'), 'SELECT,INSERT,UPDATE,DELETE'), true)
    AND COALESCE((SELECT string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' ORDER BY column_name) FROM information_schema.columns
                   WHERE table_schema = 'private' AND table_name = 'rental_firm_ops' AND column_name IN ('promoted', 'promoted_since', 'free_reminder_sent_at'))
                 = 'free_reminder_sent_at:timestamp with time zone:YES:,promoted:boolean:NO:false,promoted_since:date:YES:', false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%promoted = (promoted_since IS NOT NULL)%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_promoted_check'), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.rental_today()')) LIKE '%Asia/Famagusta%' AND pg_get_functiondef(to_regprocedure('private.rental_today()')) NOT LIKE '%Europe/Istanbul%', false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('private.rental_today()'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('private.rental_today()'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_today()') AND a.grantee = 0), false)
  UNION ALL SELECT '20261256_rental_billing','the write-once guard keeps LISTING_START_WRITE_ONCE and PARTNER_NO_WRITE_ONCE and adds DEMO_NO_LISTING_START; no correction / restart function exists (the start date is set once, never restarted)',
    COALESCE(pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%OLD.listing_start_date IS NOT NULL AND NEW.listing_start_date IS DISTINCT FROM OLD.listing_start_date%'
         AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%LISTING_START_WRITE_ONCE%'
         AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%PARTNER_NO_WRITE_ONCE%'
         AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%DEMO_NO_LISTING_START%', false)
    AND COALESCE((SELECT count(*) = 0 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'public' AND p.proname LIKE 'admin_rental%' AND (p.proname LIKE '%correct%' OR p.proname LIKE '%restart%')), false)
  UNION ALL SELECT '20261256_rental_billing','the five admin functions (launch, set_live, set_promoted, mark_reminder_sent, billing): DEFINER, owner postgres, search_path empty, EXECUTE authenticated only (not anon / service_role / PUBLIC), the admin + not-a-guest gate is the first statement; set_live keeps NOT_APPROVED < IS_DEMO < NO_CONTACT < NO_CARS in that order and stamps only through private.rental_today() when the section has launched and the date is empty; the launch stamps only active + approved + non-demo firms with no date',
    COALESCE((SELECT bool_and(to_regprocedure(f) IS NOT NULL
                AND (SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f))
                AND has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure(f), 'EXECUTE')
                AND NOT has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
                AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0)
                AND position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN pg_get_functiondef(to_regprocedure(f))) > 0
                AND pg_get_functiondef(to_regprocedure(f)) NOT LIKE '%Europe/Istanbul%')
                FROM unnest(ARRAY['public.admin_rental_mark_section_launched()','public.admin_rental_set_live(uuid,boolean)','public.admin_rental_set_promoted(uuid,boolean)',
                                  'public.admin_rental_mark_reminder_sent(uuid)','public.admin_rental_billing()']) f), false)
    AND COALESCE(position('NOT_APPROVED' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)'))) > 0
             AND position('IS_DEMO' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)'))) > position('NOT_APPROVED' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')))
             AND position('NO_CONTACT' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)'))) > position('IS_DEMO' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')))
             AND position('NO_CARS' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)'))) > position('NO_CONTACT' IN pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')))
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%SET is_active = p_live%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%IF p_live AND v_launched IS NOT NULL THEN%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%listing_start_date = private.rental_today()%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_set_live(uuid,boolean)')) LIKE '%o.listing_start_date IS NULL%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_rental_mark_section_launched()')) LIKE '%AND d.is_rental_company AND d.is_active AND NOT d.is_demo%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_mark_section_launched()')) LIKE '%o.approval_state = ''approved'' AND o.listing_start_date IS NULL%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_mark_section_launched()')) LIKE '%IF v_date IS NOT NULL THEN%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_billing()')) LIKE '%AND NOT d.is_demo%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_billing()')) LIKE '%interval ''6 months''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_billing()')) LIKE '%f.reminder IS NULL%', false)
  -- 20261257: Araç Kiralama Slice 2 (2/3): frozen monthly snapshots, the daily close, admin read + sent stamp. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261257_rental_monthly','private.rental_monthly_snapshots: RLS on, 0 policies, no privilege for anon / authenticated / service_role / PUBLIC (table + columns); (dealer_id, month) PRIMARY KEY, FK to dealers, month = first of month, counts >= 0, sent_at / sent_by together; frozen by a row trigger (BEFORE DELETE OR UPDATE) and a TRUNCATE trigger sharing one guard that raises SNAPSHOT_FROZEN / SNAPSHOT_SENT_ONCE and lets only sent_at / sent_by change',
    to_regclass('private.rental_monthly_snapshots') IS NOT NULL
    AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.rental_monthly_snapshots')), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'rental_monthly_snapshots') = 0
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.rental_monthly_snapshots')), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_monthly_snapshots') AND a.attacl IS NOT NULL), false)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('private.rental_monthly_snapshots'), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass('private.rental_monthly_snapshots'), 'SELECT,INSERT,UPDATE,DELETE'), true)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE 'PRIMARY KEY (dealer_id, month)' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_monthly_snapshots') AND conname = 'rental_monthly_snapshots_pkey'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%REFERENCES dealers(id)%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_monthly_snapshots') AND conname = 'rental_monthly_snapshots_dealer_fkey'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%EXTRACT(day FROM month)%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_monthly_snapshots') AND conname = 'rental_monthly_snapshots_month_check'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%sent_at IS NULL%sent_by IS NULL%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_monthly_snapshots') AND conname = 'rental_monthly_snapshots_sent_check'), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(oid) LIKE '%BEFORE DELETE OR UPDATE ON private.rental_monthly_snapshots FOR EACH ROW EXECUTE FUNCTION private.rental_snapshot_guard()%') FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_monthly_snapshots') AND tgname = 'rental_snapshot_guard' AND NOT tgisinternal AND tgenabled <> 'D'), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(oid) LIKE '%BEFORE TRUNCATE ON private.rental_monthly_snapshots FOR EACH STATEMENT EXECUTE FUNCTION private.rental_snapshot_guard()%') FROM pg_trigger WHERE tgrelid = to_regclass('private.rental_monthly_snapshots') AND tgname = 'rental_snapshot_no_truncate' AND NOT tgisinternal AND tgenabled <> 'D'), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.rental_snapshot_guard()')) LIKE '%SNAPSHOT_FROZEN%'
             AND pg_get_functiondef(to_regprocedure('private.rental_snapshot_guard()')) LIKE '%SNAPSHOT_SENT_ONCE%'
             AND pg_get_functiondef(to_regprocedure('private.rental_snapshot_guard()')) LIKE '%IF TG_OP IN (''DELETE'', ''TRUNCATE'') THEN%'
             AND pg_get_functiondef(to_regprocedure('private.rental_snapshot_guard()')) LIKE '%NEW.page_views IS DISTINCT FROM OLD.page_views%'
             AND pg_get_functiondef(to_regprocedure('private.rental_snapshot_guard()')) LIKE '%NEW.qr_scans IS DISTINCT FROM OLD.qr_scans%', false)
    AND COALESCE(NOT has_function_privilege('anon', to_regprocedure('private.rental_snapshot_guard()'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('private.rental_snapshot_guard()'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_snapshot_guard()') AND a.grantee = 0), false)
  UNION ALL SELECT '20261257_rental_monthly','rental_close_months: DEFINER, owner postgres, search_path empty, EXECUTE for the OWNER ONLY (no anon / authenticated / service_role / PUBLIC); does nothing before the launch, closes only finished Famagusta months, firms live by listing_start_date and never a demo, ON CONFLICT DO NOTHING, notifies admins only when rows were created, swallows no error; data_jobs row rental-monthly-close (cron_sql, maintenance, 36 hours, one owner of the job name); admin_rental_monthly / admin_rental_mark_month_sent: DEFINER, authenticated only, admin gate first',
    COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.rental_close_months(timestamptz)')), false)
    AND NOT COALESCE(has_function_privilege('anon', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE')
                  OR has_function_privilege('service_role', to_regprocedure('public.rental_close_months(timestamptz)'), 'EXECUTE'), true)
    AND NOT COALESCE((SELECT bool_or(a.grantee <> p.proowner) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_close_months(timestamptz)')), true)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%IF v_launch IS NULL THEN%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%Asia/Famagusta%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) NOT LIKE '%Europe/Istanbul%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%o.listing_start_date <= (m.month + interval ''1 month'')::date - 1%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%AND NOT d.is_demo%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%ON CONFLICT (dealer_id, month) DO NOTHING%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%IF v_rows > 0 THEN%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%INSERT INTO public.notifications (user_id, title, body, type) VALUES (r.id, ''Rental'', v_body, ''admin_alert'')%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) LIKE '%FROM public.profiles p WHERE p.role = ''admin''%'
             AND pg_get_functiondef(to_regprocedure('public.rental_close_months(timestamptz)')) NOT LIKE '%EXCEPTION%', false)
    AND COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['rental-monthly-close']), false)
    AND COALESCE((SELECT runner = 'cron_sql' AND kind = 'maintenance' AND cron_jobnames = ARRAY['rental-monthly-close'] AND schedule_note IS NULL AND expected_every = interval '36 hours' AND NOT switchable AND NOT paused
                    FROM public.data_jobs WHERE key = 'rental-monthly-close'), false)
    AND COALESCE((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                    AND position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN pg_get_functiondef(p.oid)) > 0)
                    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_rental_monthly(date)'), to_regprocedure('public.admin_rental_mark_month_sent(uuid,date)'))), false)
  -- 20261258: Araç Kiralama Slice 2 (3/3): the poster code and the scan counter. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261258_rental_qr','private.rental_firm_ops.qr_code: nullable text, UNIQUE, format CHECK (10 chars of 23456789ABCDEFGHJKLMNPQRSTUVWXYZ), no client privilege on the table or any column; the guard adds QR_CODE_WRITE_ONCE and DEMO_NO_QR and keeps the 20261256 rules; private.rental_qr_generate draws from gen_random_uuid and has no client EXECUTE',
    COALESCE((SELECT data_type = 'text' AND is_nullable = 'YES' AND column_default IS NULL FROM information_schema.columns WHERE table_schema = 'private' AND table_name = 'rental_firm_ops' AND column_name = 'qr_code'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) = 'UNIQUE (qr_code)' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_qr_code_key' AND contype = 'u'), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%23456789ABCDEFGHJKLMNPQRSTUVWXYZ%{10}%' FROM pg_constraint WHERE conrelid = to_regclass('private.rental_firm_ops') AND conname = 'rental_firm_ops_qr_code_check'), false)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('private.rental_firm_ops'), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass('private.rental_firm_ops'), 'SELECT,INSERT,UPDATE,DELETE'), true)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.rental_firm_ops') AND a.attacl IS NOT NULL), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%OLD.qr_code IS NOT NULL AND NEW.qr_code IS DISTINCT FROM OLD.qr_code%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%QR_CODE_WRITE_ONCE%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%DEMO_NO_QR%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%LISTING_START_WRITE_ONCE%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%DEMO_NO_LISTING_START%'
             AND pg_get_functiondef(to_regprocedure('private.rental_firm_ops_guard()')) LIKE '%PARTNER_NO_WRITE_ONCE%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.rental_qr_generate()')) LIKE '%gen_random_uuid()%'
             AND pg_get_functiondef(to_regprocedure('private.rental_qr_generate()')) NOT LIKE '%slug%' AND pg_get_functiondef(to_regprocedure('private.rental_qr_generate()')) NOT LIKE '%dealer%'
             AND NOT has_function_privilege('anon', to_regprocedure('private.rental_qr_generate()'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('private.rental_qr_generate()'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.rental_qr_generate()') AND a.grantee = 0), false)
  UNION ALL SELECT '20261258_rental_qr','rental_qr_scan: DEFINER, owner postgres, search_path empty, EXECUTE for anon + authenticated only (not PUBLIC, not service_role), the Worker-key check is the first statement and answers forbidden without raising, answers carry only a status, writes one bare cars / qr_scan contact_events row (no IP, user agent, user id, vehicle), never raises; admin_rental_issue_qr: DEFINER, authenticated only, admin gate first, refuses a demo firm; contact_events still refuses a client qr_scan (ce_cars_live_only has no qr_scan)',
    COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.rental_qr_scan(text)')), false)
    AND COALESCE(has_function_privilege('anon', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE')
             AND NOT has_function_privilege('service_role', to_regprocedure('public.rental_qr_scan(text)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.rental_qr_scan(text)') AND a.grantee = 0), false)
    AND COALESCE(position('BEGIN' || E'\n' || '  IF NOT public.eatery_worker_key_ok() THEN' || E'\n' || '    RETURN pg_catalog.jsonb_build_object(''status'', ''forbidden'');' IN pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)'))) > 0
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) LIKE '%''status'', ''ok''%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) LIKE '%''status'', ''not_found''%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) LIKE '%VALUES (''cars'', v_dealer, ''qr_scan'')%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) LIKE '%IF NOT FOUND OR v_demo THEN%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) NOT LIKE '%inet_client_addr%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) NOT LIKE '%auth.uid%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) NOT LIKE '%request.headers%'
             AND pg_get_functiondef(to_regprocedure('public.rental_qr_scan(text)')) NOT LIKE '%RAISE%', false)
    AND COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_rental_issue_qr(uuid)')), false)
    AND COALESCE(has_function_privilege('authenticated', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
             AND NOT has_function_privilege('anon', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
             AND NOT has_function_privilege('service_role', to_regprocedure('public.admin_rental_issue_qr(uuid)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.admin_rental_issue_qr(uuid)') AND a.grantee = 0)
             AND position('BEGIN' || E'\n' || '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' IN pg_get_functiondef(to_regprocedure('public.admin_rental_issue_qr(uuid)'))) > 0
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_issue_qr(uuid)')) LIKE '%IF v_demo THEN RAISE EXCEPTION ''IS_DEMO''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_rental_issue_qr(uuid)')) LIKE '%IF v_code IS NOT NULL THEN%', false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(with_check NOT LIKE '%qr_scan%' AND permissive = 'RESTRICTIVE') FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_events' AND policyname = 'ce_cars_live_only'), false)
    AND COALESCE((SELECT NOT c.relforcerowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.contact_events')), false)
  -- 20261181: admin_content_author answers for 'vehicle' (Araçlar S3). Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261181_vehicle_admin_author','admin_content_author has the vehicle branch, stays is_admin()-gated, DEFINER with search_path public, no anon EXECUTE',
    COALESCE(pg_get_functiondef(to_regprocedure('public.admin_content_author(text,uuid)')) LIKE '%WHEN ''vehicle''  THEN SELECT owner_id     INTO v_author FROM vehicles%'
         AND pg_get_functiondef(to_regprocedure('public.admin_content_author(text,uuid)')) LIKE '%IF NOT is_admin() THEN%'
         AND (SELECT prosecdef AND array_to_string(proconfig, ',') = 'search_path=public' FROM pg_proc
               WHERE oid = to_regprocedure('public.admin_content_author(text,uuid)'))
         AND NOT has_function_privilege('anon', to_regprocedure('public.admin_content_author(text,uuid)'), 'EXECUTE'), false)
  UNION ALL SELECT '20261165_vehicles','contact_events module vocabulary is exactly the 17-module set (incl. cars)',
    (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
       FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-zA-Z]+)''::text', 'g') AS m
      WHERE c.conrelid = to_regclass('public.contact_events') AND c.conname = 'contact_events_module_check')
    IS NOT DISTINCT FROM ARRAY['accommodation','cars','connectivity','eatery','ehliyet','events','explore','garages','grooming',
                               'homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport']
    OR EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261225_contact_events_news.sql') -- NEWS-CONTACT-EVENTS:supersede (one count, one owner: the 20261225 token owns the set once the ledger records it)
  -- 20261166: vehicles in the report flow. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261166_vehicles_moderation','auto_hide_reported_content has the vehicle branch (and keeps its five); vehicles_hide_reported RESTRICTIVE; hidden_* guarded',
    COALESCE(pg_get_functiondef(to_regprocedure('public.auto_hide_reported_content()')) LIKE '%NEW.content_type = ''vehicle''%UPDATE vehicles%'
         AND pg_get_functiondef(to_regprocedure('public.auto_hide_reported_content()')) LIKE '%UPDATE places%', false)
    AND COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND qual LIKE '%hidden_at IS NULL%'
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'vehicles_hide_reported'), false)
    AND COALESCE((SELECT pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE ON public.vehicles%guard_moderation_columns(''vehicle'')%'
                    FROM pg_trigger WHERE tgrelid = to_regclass('public.vehicles') AND tgname = 'guard_vehicle_moderation'), false)
  -- 20261183: Bandabuliya photos. The bucket is PRIVATE (signed URLs; an approved photo is read through its row) and
  -- exactly two policies name it: an adult's guest-guarded upload into pending/<uid>/, and a read gated on a row.
  -- No UPDATE/DELETE: moving pending → approved and deleting are the edge functions' (service_role). RED UNTIL IT RUNS.
  UNION ALL SELECT '20261183_marketplace_listings','bucket marketplace-photos: PRIVATE, 10 MB, jpeg/png/webp; exactly 2 storage policies (upload into pending/<uid>/ by a non-guest adult, read via row), no UPDATE/DELETE',
    COALESCE((SELECT NOT public AND file_size_limit = 10485760 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp']
                FROM storage.buckets WHERE id = 'marketplace-photos'), false)
    AND COALESCE((SELECT count(*) = 2 AND NOT bool_or(cmd IN ('UPDATE', 'DELETE', 'ALL'))
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND coalesce(qual,'') || coalesce(with_check,'') LIKE '%marketplace-photos%'), false)
    AND COALESCE((SELECT with_check LIKE '%is_anonymous_session()%' AND with_check LIKE '%''pending''%' AND with_check LIKE '%i_am_adult()%'
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND policyname = 'marketplace photos upload own pending'), false)
  -- 20261183: ONE report hides a listing (Berke 2026-11-07), and the vehicle and place branches survive the rewrite.
  UNION ALL SELECT '20261183_marketplace_listings','auto_hide_reported_content: one report hides a listing; the vehicle and place branches stay',
    COALESCE(pg_get_functiondef(to_regprocedure('public.auto_hide_reported_content()')) LIKE '%NEW.content_type = ''listing''%UPDATE marketplace_listings%'
         AND pg_get_functiondef(to_regprocedure('public.auto_hide_reported_content()')) LIKE '%UPDATE vehicles%'
         AND pg_get_functiondef(to_regprocedure('public.auto_hide_reported_content()')) LIKE '%UPDATE places%', false)
  -- 20261183: the report reasons gain prohibited_item. Derived from the constraint text, as the 1026 type token is.
  UNION ALL SELECT '20261183_marketplace_listings','content_reports reason vocabulary is exactly the 5 old reasons plus prohibited_item',
    (SELECT array_agg(DISTINCT m[1] ORDER BY m[1])
       FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
      WHERE c.conrelid = to_regclass('public.content_reports') AND c.conname = 'content_reports_reason_check')
    IS NOT DISTINCT FROM ARRAY['false_info','harassment','offensive','other','prohibited_item','spam']
  -- 20261183 ADDS 'marketplace' to the live list rather than restating it, so other modules' types survive.
  -- Asserted as containment, not equality: the full list belongs to no single migration. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261183_marketplace_listings','notifications_type_check admits marketplace and still admits message and weekend',
    COALESCE((SELECT array_agg(m[1])
                FROM pg_constraint c, LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') AS m
               WHERE c.conrelid = to_regclass('public.notifications') AND c.conname = 'notifications_type_check')
             @> ARRAY['marketplace','message','weekend'], false)
  -- 20261183: the 18+ gate asks about the CALLER only (no uuid argument), through the one SQL home of the age rule.
  UNION ALL SELECT '20261183_marketplace_listings','i_am_adult(): caller-only, via private.is_adult_on, no anon EXECUTE',
    COALESCE(pg_get_functiondef(to_regprocedure('public.i_am_adult()')) LIKE '%private.is_adult_on(%'
         AND NOT has_function_privilege('anon', to_regprocedure('public.i_am_adult()'), 'EXECUTE'), false)
  -- 20261184: one inbox per kind. The () overload is gone (it would list Bandabuliya threads in Student Hub), the
  -- (text) one is authenticated-only, and a listing thread is unique per pair AND listing. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261184_marketplace_messaging','list_conversations(text) replaces list_conversations(); one live thread per pair per listing',
    to_regprocedure('public.list_conversations()') IS NULL
    AND COALESCE(has_function_privilege('authenticated', to_regprocedure('public.list_conversations(text)'), 'EXECUTE')
             AND NOT has_function_privilege('anon', to_regprocedure('public.list_conversations(text)'), 'EXECUTE'), false)
    AND EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'conversations'
                AND indexname = 'conversations_one_live_per_listing'
                AND indexdef LIKE 'CREATE UNIQUE INDEX%(pair_lo, pair_hi, listing_id)%kind = ''listing''%')
    AND COALESCE(NOT has_function_privilege('authenticated', to_regprocedure('public.send_listing_message(uuid,text)'), 'EXECUTE'), false)
  -- 20261185: the retention RPCs are service_role-only (the nightly function), and a purge keeps chats: the
  -- listing link must stay ON DELETE SET NULL. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261185_marketplace_maintenance','retention RPCs service_role-only; purge keeps chats (listing_id ON DELETE SET NULL)',
    COALESCE(has_function_privilege('service_role', to_regprocedure('public.marketplace_maintenance(boolean)'), 'EXECUTE')
         AND has_function_privilege('service_role', to_regprocedure('public.marketplace_orphan_objects(integer)'), 'EXECUTE')
         AND NOT has_function_privilege('authenticated', to_regprocedure('public.marketplace_maintenance(boolean)'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.marketplace_maintenance(boolean)'), 'EXECUTE')
         AND NOT has_function_privilege('authenticated', to_regprocedure('public.marketplace_orphan_objects(integer)'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.marketplace_orphan_objects(integer)'), 'EXECUTE'), false)
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conname = 'conversations_listing_id_fkey' AND confdeltype = 'n')
  -- 20261190: the Bandabuliya terms gate. The floor is ONE line in ONE helper (the caller's own terms_version, a plain text
  -- comparison); the six replaced bodies only ASK it. Anchored to code shapes (the RAISE and the call), never to a bare word
  -- that a comment could carry. RED UNTIL IT RUNS, and red again if 20261183/84 are re-applied on top (their bodies are ungated).
  UNION ALL SELECT '20261190_marketplace_terms','i_have_marketplace_terms(): caller-only (no uuid overload), STABLE SECURITY DEFINER, text comparison on the caller''s own row, authenticated + service_role yes / anon no',
    COALESCE(pg_get_functiondef(to_regprocedure('public.i_have_marketplace_terms()')) LIKE '%STABLE SECURITY DEFINER%'
         AND pg_get_functiondef(to_regprocedure('public.i_have_marketplace_terms()')) LIKE '%p.terms_version COLLATE "C" >= ''%'' FROM profiles p WHERE p.id = auth.uid()%'
         AND to_regprocedure('public.i_have_marketplace_terms(uuid)') IS NULL
         AND has_function_privilege('authenticated', to_regprocedure('public.i_have_marketplace_terms()'), 'EXECUTE')
         AND has_function_privilege('service_role', to_regprocedure('public.i_have_marketplace_terms()'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.i_have_marketplace_terms()'), 'EXECUTE'), false)
  UNION ALL SELECT '20261190_marketplace_terms','marketplace_listing_insert_guard: terms check after the sign-in check, before the age gate',
    COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_listing_insert_guard()')) ~ 'AUTH_REQUIRED[^;]*;\s*END IF;\s*IF NOT i_have_marketplace_terms\(\) THEN\s*RAISE EXCEPTION ''TERMS_REQUIRED'';.*RAISE EXCEPTION ''NOT_ADULT''', false)
  UNION ALL SELECT '20261190_marketplace_terms','marketplace_listing_update_guard: terms check on an item-column change or a status change other than to sold, from the OLD/NEW difference (not the trusted switch); still SECURITY INVOKER',
    COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_listing_update_guard()')) LIKE '%v_content_edit := ROW(NEW.title,%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_listing_update_guard()')) LIKE '%NEW.status IS DISTINCT FROM OLD.status AND NEW.status IS DISTINCT FROM ''sold''%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_listing_update_guard()')) LIKE '%IF v_content_edit AND auth.uid() IS NOT NULL AND NOT i_have_marketplace_terms() THEN%RAISE EXCEPTION ''TERMS_REQUIRED'';%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_listing_update_guard()')) NOT LIKE '%SECURITY DEFINER%', false)
  UNION ALL SELECT '20261190_marketplace_terms','renew_marketplace_listing: terms check right after the sign-in check',
    COALESCE(pg_get_functiondef(to_regprocedure('public.renew_marketplace_listing(uuid)')) ~ 'AUTH_REQUIRED[^;]*;\s*END IF;\s*IF NOT i_have_marketplace_terms\(\) THEN\s*RAISE EXCEPTION ''TERMS_REQUIRED'';', false)
  UNION ALL SELECT '20261190_marketplace_terms','marketplace_photo_insert_guard: terms check before the listing lookup',
    COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_photo_insert_guard()')) ~ 'IF NOT i_have_marketplace_terms\(\) THEN\s*RAISE EXCEPTION ''TERMS_REQUIRED'';\s*END IF;\s*IF NOT EXISTS \(SELECT 1 FROM marketplace_listings', false)
  UNION ALL SELECT '20261190_marketplace_terms','send_listing_message: terms word after the thread-membership check and BEFORE the safety-notice word',
    COALESCE(pg_get_functiondef(to_regprocedure('public.send_listing_message(uuid,text)')) ~ 'RAISE EXCEPTION ''NO_SUCH_CONVERSATION'';.*RAISE EXCEPTION ''TERMS_REQUIRED'';.*RAISE EXCEPTION ''NOTICE_REQUIRED''', false)
  UNION ALL SELECT '20261190_marketplace_terms','start_listing_conversation: terms word right after the sign-in check and BEFORE the safety-notice word',
    COALESCE(pg_get_functiondef(to_regprocedure('public.start_listing_conversation(uuid,text)')) ~ 'AUTH_REQUIRED[^;]*;\s*END IF;\s*IF NOT i_have_marketplace_terms\(\) THEN\s*RAISE EXCEPTION ''TERMS_REQUIRED'';.*RAISE EXCEPTION ''NOTICE_REQUIRED''', false)
  -- 20261190 negative, paired with its positives: Student Hub's two bodies ask nothing of the Bandabuliya terms, and the
  -- listing thread still reaches the guarded path through send_message.
  UNION ALL SELECT '20261190_marketplace_terms','Student Hub send_message / start_conversation do not raise the terms word; send_message still hands a listing thread to send_listing_message',
    COALESCE(pg_get_functiondef(to_regprocedure('public.send_message(uuid,text)')) NOT LIKE '%RAISE EXCEPTION ''TERMS_REQUIRED''%'
         AND pg_get_functiondef(to_regprocedure('public.start_conversation(uuid,text)')) NOT LIKE '%RAISE EXCEPTION ''TERMS_REQUIRED''%'
         AND pg_get_functiondef(to_regprocedure('public.send_message(uuid,text)')) LIKE '%RETURN send_listing_message(p_conversation_id, p_body);%'
         AND pg_get_functiondef(to_regprocedure('public.start_conversation(uuid,text)')) LIKE '%IF NOT can_see_student_lists() THEN%', false)
  -- 20261192: notifications.listing_id. (a) SET NULL, never CASCADE: a purged listing or a deleted seller must not delete a
  -- notice through this FK (it runs as an UPDATE; notifications has no triggers, owned by the 1087 token). confdeltype and
  -- confrelid, not a rendered string. A missing FK makes the subselect NULL, so the token is false, not an error.
  UNION ALL SELECT '20261192_notifications_listing_id','notifications_listing_id_fkey is ON DELETE SET NULL to marketplace_listings',
    COALESCE((SELECT c.contype = 'f' AND c.confdeltype = 'n' AND c.confrelid = to_regclass('public.marketplace_listings')
                FROM pg_constraint c WHERE c.conrelid = to_regclass('public.notifications') AND c.conname = 'notifications_listing_id_fkey'), false)
  -- 20261192: (b) listing_id is not client-writable: anon and authenticated hold no INSERT or UPDATE on it; authenticated reads it
  -- (own rows only, by RLS); service_role inserts it. Derived through pg_attribute: has_column_privilege RAISES for an absent column,
  -- which would kill the whole report. No row (column absent) -> bool_and NULL -> false. The 1088 token owns "read is the only writable column".
  UNION ALL SELECT '20261192_notifications_listing_id','notifications.listing_id: no INSERT/UPDATE for anon or authenticated; authenticated SELECT; service_role INSERT',
    COALESCE((SELECT bool_and(
                  NOT has_column_privilege('anon', a.attrelid, a.attname, 'INSERT')
              AND NOT has_column_privilege('anon', a.attrelid, a.attname, 'UPDATE')
              AND NOT has_column_privilege('authenticated', a.attrelid, a.attname, 'INSERT')
              AND NOT has_column_privilege('authenticated', a.attrelid, a.attname, 'UPDATE')
              AND has_column_privilege('authenticated', a.attrelid, a.attname, 'SELECT')
              AND has_column_privilege('service_role', a.attrelid, a.attname, 'INSERT'))
                FROM pg_attribute a
               WHERE a.attrelid = to_regclass('public.notifications') AND a.attname = 'listing_id' AND NOT a.attisdropped), false)
  -- 20261196: the photo review reminder. (a) The grants are its ONLY guard (under cron auth.uid() is NULL): service_role
  -- yes (positive), anon / authenticated no. Through to_regprocedure + COALESCE: absent = false, never an error. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261196_marketplace_photo_review_reminder','marketplace_photo_review_reminder(): SECURITY DEFINER, service_role EXECUTE, anon / authenticated none',
    COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.marketplace_photo_review_reminder()'))
         AND has_function_privilege('service_role', to_regprocedure('public.marketplace_photo_review_reminder()'), 'EXECUTE')
         AND NOT has_function_privilege('authenticated', to_regprocedure('public.marketplace_photo_review_reminder()'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.marketplace_photo_review_reminder()'), 'EXECUTE'), false)
  -- 20261196 (b) the rule, anchored to code shapes (pg_get_functiondef carries comments, so never a bare word): the 30-minute
  -- window; ONE waiting predicate (pending AND the listing not deleted) feeding both the count and the "new" test; the stamp
  -- only after at least one admin was told; admins only; the log kind.
  UNION ALL SELECT '20261196_marketplace_photo_review_reminder','marketplace_photo_review_reminder(): 30-minute window, one waiting predicate (pending + deleted_at IS NULL) for count and new, stamp only when n > 0, admins only',
    COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%IF v_last IS NOT NULL AND v_last > now() - interval ''30 minutes'' THEN%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%count(*) FILTER (WHERE v_last IS NULL OR p.created_at > v_last)%WHERE p.status = ''pending'' AND l.deleted_at IS NULL;%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%IF v_count < 1 OR v_new < 1 THEN%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%FROM profiles WHERE role = ''admin'' LOOP%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%VALUES (r.id, ''mk_photos_waiting'', req)%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%IF n > 0 THEN%INSERT INTO marketplace_photo_reminder_state (id, last_sent_at) VALUES (true, now())%ON CONFLICT (id) DO UPDATE SET last_sent_at = excluded.last_sent_at;%', false)
  -- 20261196 (c) the push data. The tap must open the admin screen; the module's own screen key would send production
  -- bundles to a listing with a null id. Negative anchored to the tuple shape ('tab', 'marketplace' is legitimate), paired
  -- with the positive.
  UNION ALL SELECT '20261196_marketplace_photo_review_reminder','marketplace_photo_review_reminder(): push data screen admin / tab marketplace / view photos, never screen marketplace (the text is owned by 20261218)',
    COALESCE(pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) LIKE '%jsonb_build_object(''screen'', ''admin'', ''tab'', ''marketplace'', ''view'', ''photos'')%'
         AND pg_get_functiondef(to_regprocedure('public.marketplace_photo_review_reminder()')) NOT LIKE '%''screen'', ''marketplace''%', false)
  -- 20261196 (d) the state table: RLS on, NO policies (only the DEFINER function writes it), no privilege for anon /
  -- authenticated, exactly one row. Section I sees RLS too; this token owns the zero-policy and no-grant halves.
  UNION ALL SELECT '20261196_marketplace_photo_review_reminder','marketplace_photo_reminder_state: RLS on, 0 policies, no anon / authenticated privilege, one row',
    COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.marketplace_photo_reminder_state')), false)
    AND to_regclass('public.marketplace_photo_reminder_state') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'marketplace_photo_reminder_state')
    AND COALESCE((SELECT NOT has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                     AND NOT has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   FROM pg_class c WHERE c.oid = to_regclass('public.marketplace_photo_reminder_state')), false)
    AND COALESCE((SELECT (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.marketplace_photo_reminder_state', false, true, '')))[1]::text = '1'
                   WHERE to_regclass('public.marketplace_photo_reminder_state') IS NOT NULL), false)
  -- 20261167: the go-live blast can reach the cars waitlist. Registered ahead of the apply; RED UNTIL IT RUNS.
  UNION ALL SELECT '20261167_cars_waitlist_notify','notify path covers cars (allow-list, Turkish row, English fallback)',
    COALESCE(pg_get_functiondef(to_regprocedure('public.notify_module_waitlist(text)')) LIKE '%''duyurular'',''cars'')%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.module_notif_text(text,text,text)')) LIKE '%(''cars'',''Turkish'',''Araçlar'')%'
             AND pg_get_functiondef(to_regprocedure('public.module_notif_text(text,text,text)')) LIKE '%(''cars'',''Cars'')%', false)
  -- 20261268 (the undo of 20261264 + 20261266): PENDING BY DESIGN, like 20261249: green while its ledger row is absent. Once the undo is recorded, each half
  -- asserts its END STATE unless that file was applied again (recorded): 64 = ev_guard_write is the 7 Dec body (md5), 6 events policies without
  -- events_insert_admin_only, table-level SELECT back for anon + authenticated (organizer_id readable), no admin_event_organizers, no places_guard_private_photos
  -- (function or trigger), none of the six storage policies, the old event-images pair present; 66 = no place_photo_changes, no photo-change RPC, no places_guard_photo_lock
  -- (function or trigger). The storage.objects count is owned by the 1042 token (43 while undone). The 20261264 / 20261266 rows below are filtered by report_f meanwhile.
  -- The two buckets place-submissions + photo-quarantine STAY after the undo (a migration cannot delete Storage objects) and may hold user photos, so once the undo is
  -- recorded each must exist and be PRIVATE, one check per bucket, UNCONDITIONALLY (also when 20261264 is applied again: its own row is filtered out by report_f then too).
  UNION ALL SELECT '20261268_undo_events_photos_security','undone state: pending until 20261268 is applied; then each of 20261264 / 20261266 not recorded = its objects gone, the 7 Dec ev_guard_write, events policies / grants back, the old event-images pair back',
    CASE WHEN NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261268_undo_events_photos_security.sql') THEN true
    ELSE (
      EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql')
      OR (
        COALESCE(md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()'))) = '7174f9e43571794634ff3553f336d18b', false)
        AND COALESCE((SELECT count(*) = 6 AND count(*) FILTER (WHERE policyname = 'events_insert_admin_only') = 0
                        FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events'), false)
        AND COALESCE(has_table_privilege('anon', to_regclass('public.events'), 'SELECT') AND has_table_privilege('authenticated', to_regclass('public.events'), 'SELECT')
                     AND has_column_privilege('anon', to_regclass('public.events'), 'organizer_id', 'SELECT')
                     AND has_column_privilege('authenticated', to_regclass('public.events'), 'organizer_id', 'SELECT'), false)
        AND to_regprocedure('public.admin_event_organizers(uuid[])') IS NULL
        AND to_regprocedure('public.places_guard_private_photos()') IS NULL
        AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.places') AND tgname = 'places_guard_private_photos')
        AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                         AND (policyname IN ('event_images_admin_insert', 'event_images_admin_delete') OR policyname LIKE 'place\_submissions\_%'))
        AND COALESCE((SELECT count(*) = 2 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                         AND policyname IN ('authenticated upload event images', 'organizer delete own event images')), false)
      )
    ) AND (
      EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261266_place_photo_changes.sql')
      OR (
        to_regclass('public.place_photo_changes') IS NULL
        AND to_regprocedure('public.request_place_photo_change(uuid,text[],text[])') IS NULL
        AND to_regprocedure('public.approve_place_photo_change(uuid)') IS NULL
        AND to_regprocedure('public.reject_place_photo_change(uuid)') IS NULL
        AND to_regprocedure('public.places_guard_photo_lock()') IS NULL
        AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.places') AND tgname = 'places_guard_photo_lock')
      )
    ) AND COALESCE((SELECT NOT public FROM storage.buckets WHERE id = 'place-submissions'), false)
      AND COALESCE((SELECT NOT public FROM storage.buckets WHERE id = 'photo-quarantine'), false) END
  -- 20261264 (a): events. Only an admin inserts (a RESTRICTIVE policy), the 7-policy set, organizer_id readable by NOBODY with an app key
  -- (the table-level SELECT is gone, 24 of 25 columns granted, PUBLIC too), and the guard body carries the owner rules (anchored to the code shapes:
  -- the re-queue assignment, the cancelled refusal, the feed-column refusal). Derived counts, never a name list of columns. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261264_events_photos_security','events: admin-only INSERT (RESTRICTIVE), 7 policies, organizer_id unreadable for anon + authenticated (24 of 25 columns readable, no table-level SELECT), guard v2 rules',
    COALESCE((SELECT count(*) = 7
                AND count(*) FILTER (WHERE policyname = 'events_insert_admin_only' AND cmd = 'INSERT' AND permissive = 'RESTRICTIVE'
                                       AND with_check LIKE '%is_admin()%') = 1
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events'), false)
    AND NOT COALESCE(has_column_privilege('anon', to_regclass('public.events'), 'organizer_id', 'SELECT'), true)
    AND NOT COALESCE(has_column_privilege('authenticated', to_regclass('public.events'), 'organizer_id', 'SELECT'), true)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('public.events'), 'SELECT'), true)
    AND NOT COALESCE(has_table_privilege('authenticated', to_regclass('public.events'), 'SELECT'), true)
    AND COALESCE((SELECT count(*) FILTER (WHERE a.attnum > 0 AND NOT a.attisdropped
                                           AND has_column_privilege('anon', a.attrelid, a.attname, 'SELECT')
                                           AND has_column_privilege('authenticated', a.attrelid, a.attname, 'SELECT')) = 24
                         AND count(*) FILTER (WHERE a.attnum > 0 AND NOT a.attisdropped) = 25
                    FROM pg_attribute a WHERE a.attrelid = to_regclass('public.events')), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%ev_guard_write v2 (20261264)%'
             AND pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%NEW.status := ''pending'';%'
             AND pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%OLD.status = ''cancelled''%'
             AND pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%NEW.source IS DISTINCT FROM OLD.source%'
             AND pg_get_functiondef(to_regprocedure('public.ev_guard_write()')) LIKE '%NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at%', false)
  -- 20261264 (b): admin_event_organizers is DEFINER with a pinned path, gated on is_admin(), EXECUTE for authenticated only (anon and PUBLIC revoked BY NAME:
  -- a new function is born with anon in its ACL).
  -- The only functions that mention organizer_id are that one and the guard (derived, so a new leak shows). RED UNTIL IT RUNS.
  UNION ALL SELECT '20261264_events_photos_security','admin_event_organizers: DEFINER, pinned, gated, authenticated only; no other function reads events.organizer_id',
    COALESCE((SELECT p.prosecdef AND p.proconfig::text ILIKE '%search_path=public, pg_temp%'
                     AND pg_get_functiondef(p.oid) LIKE '%IF NOT is_admin()%'
                     AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                     AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_event_organizers(uuid[])')), false)
    AND COALESCE((SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname)
                    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ILIKE '%organizer_id%')
                  = 'public.admin_event_organizers, public.ev_guard_write', false)
  -- 20261264 (c): the photo buckets. event-images admin-only writes, no limits (unchanged); place-submissions PRIVATE 5 MB; photo-quarantine PRIVATE and reached by NO
  -- policy; the old event-images pair gone; every permissive storage.objects policy names a bucket; the place-submissions set is exactly insert / select / delete / admin_move.
  UNION ALL SELECT '20261264_events_photos_security','buckets: event-images public, no size/mime limit, admin-only writes; place-submissions + photo-quarantine PRIVATE; place-submissions policies exact; none reaches photo-quarantine',
    COALESCE((SELECT public AND file_size_limit IS NULL AND allowed_mime_types IS NULL FROM storage.buckets WHERE id = 'event-images'), false)
    AND COALESCE((SELECT NOT public AND file_size_limit = 5242880 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp'] FROM storage.buckets WHERE id = 'place-submissions'), false)
    AND COALESCE((SELECT NOT public FROM storage.buckets WHERE id = 'photo-quarantine'), false)
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND policyname IN ('authenticated upload event images', 'organizer delete own event images'))
    AND COALESCE((SELECT count(*) = 2 AND bool_and(roles = ARRAY['authenticated']::name[] AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%is_admin()%' AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%is_anonymous_session()%')
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname IN ('event_images_admin_insert', 'event_images_admin_delete')), false)
    AND COALESCE((SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname COLLATE "C")
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'place\_submissions\_%')
                  = 'place_submissions_admin_move:UPDATE,place_submissions_delete:DELETE,place_submissions_insert:INSERT,place_submissions_select:SELECT', false)
    AND COALESCE((SELECT bool_and(roles = ARRAY['authenticated']::name[] AND coalesce(qual, '') || coalesce(with_check, '') LIKE '%is_anonymous_session()%')
                    FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'place\_submissions\_%'), false)
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND coalesce(qual, '') || coalesce(with_check, '') ~ '(^|[^a-z0-9_-])photo-quarantine($|[^a-z0-9_-])')
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE'
                     AND coalesce(qual, '') || coalesce(with_check, '') NOT LIKE '%bucket_id%')
  -- 20261264 (d): the places trigger body (code shapes), DEFINER, pinned path, not callable by anon / authenticated / PUBLIC. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261264_events_photos_security','places_guard_private_photos: DEFINER, pinned, reads storage.objects for place-submissions, refuses with check_violation, not EXECUTE-able by app roles',
    COALESCE((SELECT p.prosecdef AND p.proconfig::text ILIKE '%search_path=public, pg_temp%'
                     AND pg_get_functiondef(p.oid) LIKE '%o.bucket_id = ''place-submissions'' AND o.name = x.p%'
                     AND pg_get_functiondef(p.oid) LIKE '%/storage/v1/object/public/place-photos/%'
                     AND pg_get_functiondef(p.oid) LIKE '%ERRCODE = ''check_violation''%'
                     AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                     AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.places_guard_private_photos()')), false)
  -- 20261266 (a): place_photo_changes. RLS on, exactly the seven columns, pk + UNIQUE(place_id) + two cascading FKs + the <= 5 CHECK + the new_paths / new_object_ids same-length CHECK, the FULL policy set = one SELECT policy
  -- (authenticated, guest-guarded, owner-or-admin), anon holds nothing, authenticated holds SELECT only (table and columns), PUBLIC nothing. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261266_place_photo_changes','place_photo_changes: RLS on, 7 columns, pk + unique(place_id) + 2 cascading FKs + <=5 CHECK + same-length CHECK, one SELECT policy (guest-guarded owner-or-admin), anon none, authenticated SELECT only',
    COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.place_photo_changes')), false)
    AND COALESCE((SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ', ' ORDER BY attnum) = 'id:uuid, place_id:uuid, submitted_by:uuid, photos:text[], new_paths:text[], new_object_ids:uuid[], created_at:timestamp with time zone'
                    FROM pg_attribute WHERE attrelid = to_regclass('public.place_photo_changes') AND attnum > 0 AND NOT attisdropped), false)
    AND COALESCE((SELECT count(*) FILTER (WHERE contype = 'p') = 1
                       AND count(*) FILTER (WHERE contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (place_id)') = 1
                       AND count(*) FILTER (WHERE contype = 'f' AND confdeltype = 'c') = 2 AND count(*) FILTER (WHERE contype = 'f') = 2
                       AND count(*) FILTER (WHERE contype = 'c' AND pg_get_constraintdef(oid) LIKE '%cardinality(photos)%<= 5%') = 1
                       AND count(*) FILTER (WHERE contype = 'c' AND conname = 'place_photo_changes_new_lengths_check' AND pg_get_constraintdef(oid) LIKE '%cardinality(new_paths) = cardinality(new_object_ids)%') = 1
                    FROM pg_constraint WHERE conrelid = to_regclass('public.place_photo_changes')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(policyname = 'place_photo_changes_select' AND cmd = 'SELECT' AND roles::text = '{authenticated}' AND permissive = 'PERMISSIVE'
                                                   AND qual LIKE '%is_anonymous_session()%' AND qual LIKE '%submitted_by%' AND qual LIKE '%auth.uid()%' AND qual LIKE '%is_admin()%')
                    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'place_photo_changes'), false)
    AND COALESCE(NOT has_table_privilege('anon', to_regclass('public.place_photo_changes'), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                 AND NOT has_any_column_privilege('anon', to_regclass('public.place_photo_changes'), 'SELECT,INSERT,UPDATE,REFERENCES')
                 AND NOT has_table_privilege('authenticated', to_regclass('public.place_photo_changes'), 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                 AND NOT has_any_column_privilege('authenticated', to_regclass('public.place_photo_changes'), 'INSERT,UPDATE,REFERENCES')
                 AND has_table_privilege('authenticated', to_regclass('public.place_photo_changes'), 'SELECT')
                 AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.place_photo_changes') AND a.grantee = 0), false)
  -- 20261266 (b): the three RPCs and the lock trigger function: DEFINER, pinned path, no PUBLIC / anon grantee, authenticated EXECUTE on the RPCs and NOT on the trigger function;
  -- code shapes (anchored): the server-built base URL, the guest guard, the place-submissions existence check that also reads the storage id, the duplicate and at-least-one refusals, the ownership and status checks, the admin checks, the
  -- publish-first check with the same-storage-id requirement (approve), the new_paths read (reject), the lock's session / active / admin shape; the trigger fires BEFORE UPDATE only (the INSERT-trigger count of 20261207 is untouched). RED UNTIL IT RUNS.
  UNION ALL SELECT '20261266_place_photo_changes','photo-change RPCs + places_guard_photo_lock: DEFINER, pinned, ACL (no PUBLIC / anon), code shapes, trigger BEFORE UPDATE only',
    COALESCE((SELECT count(*) = 4 AND bool_and(p.prosecdef AND p.proconfig::text ILIKE '%search_path=public, pg_temp%' AND pg_get_userbyid(p.proowner) = 'postgres'
                                                AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE a.grantee = 0 OR r.rolname = 'anon')
                                                AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = (p.proname <> 'places_guard_photo_lock'))
                FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.request_place_photo_change(uuid,text[],text[])'), to_regprocedure('public.approve_place_photo_change(uuid)'),
                                              to_regprocedure('public.reject_place_photo_change(uuid)'), to_regprocedure('public.places_guard_photo_lock()'))), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%https://jeihxnwqytnxtytgkzgf.supabase.co/storage/v1/object/public/place-photos/%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%IF v_uid IS NULL OR public.is_anonymous_session() THEN%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%o.bucket_id = ''place-submissions'' AND o.name = v_item%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%v_place.submitted_by IS DISTINCT FROM v_uid AND v_place.provider_id IS DISTINCT FROM v_uid%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%v_place.status IS DISTINCT FROM ''active''%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%SELECT o.id INTO v_oid FROM storage.objects o WHERE o.bucket_id = ''place-submissions'' AND o.name = v_item%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%request_place_photo_change: at least one photo%'
             AND pg_get_functiondef(to_regprocedure('public.request_place_photo_change(uuid,text[],text[])')) LIKE '%request_place_photo_change: duplicate photo%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) LIKE '%OR NOT public.is_admin() THEN%'
             AND pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) LIKE '%o.bucket_id = ''place-photos'' AND o.name = n.p AND o.id = n.obj%'
             AND pg_get_functiondef(to_regprocedure('public.approve_place_photo_change(uuid)')) LIKE '%o.bucket_id = ''place-submissions'' AND o.name = n.p%'
             AND pg_get_functiondef(to_regprocedure('public.reject_place_photo_change(uuid)')) LIKE '%unnest(v_chg.new_paths)%'
             AND pg_get_functiondef(to_regprocedure('public.reject_place_photo_change(uuid)')) LIKE '%OR NOT public.is_admin() THEN%'
             AND pg_get_functiondef(to_regprocedure('public.places_guard_photo_lock()')) LIKE '%IF auth.uid() IS NULL THEN%'
             AND pg_get_functiondef(to_regprocedure('public.places_guard_photo_lock()')) LIKE '%OLD.status IS NOT DISTINCT FROM ''active''%'
             AND pg_get_functiondef(to_regprocedure('public.places_guard_photo_lock()')) LIKE '%role = ''admin''%', false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 8) = 0)
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.places') AND t.tgname = 'places_guard_photo_lock' AND NOT t.tgisinternal), false)
  -- (Bucket ids are matched on a boundary, not as a substring: 'place-photos' is inside the marketplace-photos bucket, whose two policies must not count.)
  -- 20261265 (phase 2, applied only after the app OTA that uploads to place-submissions is live): TWO legal states. Not recorded in the ledger = place_photos_upload is
  -- still there (old app builds upload straight to place-photos). Recorded = the only INSERT reaching place-photos is the admin one and the bucket is 5 MB jpeg/png/webp.
  UNION ALL SELECT '20261265_place_photos_admin_insert','place-photos writes: phase 1 state (place_photos_upload present) until 20261265 is recorded, then admin-only INSERT + 5 MB jpeg/png/webp',
    CASE WHEN EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261265_place_photos_admin_insert.sql')
      THEN COALESCE((SELECT count(*) = 1 AND bool_and(policyname = 'place_photos_admin_insert' AND with_check LIKE '%is_admin()%' AND with_check LIKE '%is_anonymous_session()%')
                       FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('INSERT', 'ALL') AND permissive = 'PERMISSIVE'
                        AND coalesce(qual, '') || coalesce(with_check, '') ~ '(^|[^a-z0-9_-])place-photos($|[^a-z0-9_-])'), false)
           AND COALESCE((SELECT public AND file_size_limit = 5242880 AND allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp'] FROM storage.buckets WHERE id = 'place-photos'), false)
      ELSE EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'place_photos_upload')
           AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'place_photos_admin_insert')
    END
  -- 20261269: hs_guard_owner_update() refuses a non-admin owner changing is_partner (behaviour-only CREATE OR REPLACE, so the code shape is the token). Positive tokens: the status refusal and the no-JWT
  -- refusal are still there, it is still SECURITY INVOKER, and the trigger is enabled BEFORE UPDATE with no column list. RED UNTIL IT RUNS.
  UNION ALL SELECT '20261269_hs_guard_owner_is_partner','hs_guard_owner_update refuses a non-admin is_partner change; status + no-JWT refusals kept; INVOKER; trigger BEFORE UPDATE, no column list',
    COALESCE(pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()')) LIKE '%NEW.is_partner IS DISTINCT FROM OLD.is_partner%'
             AND pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()')) LIKE '%home_services: is_partner is admin-only%'
             AND pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()')) LIKE '%NEW.status IS DISTINCT FROM OLD.status%'
             AND pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()')) LIKE '%no system-context updates allowed%'
             AND pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()')) NOT LIKE '%SECURITY DEFINER%', false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND t.tgattr::text = ''
                                                   AND t.tgfoid = to_regprocedure('public.hs_guard_owner_update()'))
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.home_services') AND t.tgname = 'hs_guard_owner_update' AND NOT t.tgisinternal), false)

  -- 20261270: Admin redesign slice 0 file b (users, audit log, provider lock). Registered ahead of the apply; RED UNTIL IT RUNS.
  -- One count, one owner: this file changes no count another token asserts (no token counts profiles triggers, public functions or data_jobs rows; the 1210 token
  -- owns the switchable set, the 1205 Q2 row derives coverage), so nothing is retired. Each token below owns its own facts.
  UNION ALL SELECT '20261270_admin_users_audit_lock','private.admin_audit: RLS on, 0 policies, no privilege for anon / authenticated / service_role / PUBLIC (table + columns), no foreign key either way; the 8 columns; the two CHECK names; one row-level AFTER DELETE scrub trigger on profiles whose function swallows its own errors',
    to_regclass('private.admin_audit') IS NOT NULL
    AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.admin_audit')), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'admin_audit') = 0
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.admin_audit')), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.admin_audit') AND a.attacl IS NOT NULL), false)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('private.admin_audit'), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass('private.admin_audit'), 'SELECT,INSERT,UPDATE,DELETE')
                  OR has_table_privilege('service_role', to_regclass('private.admin_audit'), 'SELECT,INSERT,UPDATE,DELETE'), true)
    AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = to_regclass('private.admin_audit') OR confrelid = to_regclass('private.admin_audit')))
    AND COALESCE((SELECT string_agg(attname, ',' ORDER BY attnum) = 'id,at,actor_id,action,target_kind,target_ref,detail' FROM pg_attribute WHERE attrelid = to_regclass('private.admin_audit') AND attnum > 0 AND NOT attisdropped), false)
    AND COALESCE((SELECT count(*) = 2 FROM pg_constraint WHERE conrelid = to_regclass('private.admin_audit') AND conname IN ('admin_audit_action_check', 'admin_audit_target_kind_check')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(oid) LIKE '%AFTER DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.admin_audit_forget_user()%' AND tgenabled <> 'D')
                    FROM pg_trigger WHERE tgrelid = to_regclass('public.profiles') AND tgname = 'admin_audit_forget_user' AND NOT tgisinternal), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.admin_audit_forget_user()')) LIKE '%EXCEPTION WHEN OTHERS%'
             AND pg_get_functiondef(to_regprocedure('private.admin_audit_scrub_user(uuid)')) LIKE '%SET actor_id = NULL WHERE actor_id = p_id%'
             AND pg_get_functiondef(to_regprocedure('private.admin_audit_scrub_user(uuid)')) LIKE '%target_kind = ''user'' AND target_ref = p_id::text%', false)
    AND COALESCE((SELECT count(*) = 1 FROM public.data_jobs WHERE cron_jobnames @> ARRAY['purge-admin-audit']), false)
    AND COALESCE((SELECT runner = 'cron_sql' AND kind = 'retention' AND cron_jobnames = ARRAY['purge-admin-audit'] AND schedule_note IS NULL AND expected_every = interval '36 hours' AND NOT switchable AND NOT paused
                    FROM public.data_jobs WHERE key = 'purge-admin-audit'), false)
  UNION ALL SELECT '20261270_admin_users_audit_lock','provider lock: guard_provider_profile is DEFINER, search_path empty, BEFORE UPDATE OF role, ugc_banned_until, enabled; refuses PROVIDER_LOCKED only with a user JWT (auth.uid() IS NOT NULL) on a role outside customer/admin when the role or the ban changes; no EXECUTE for any client role',
    COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 8) = 0
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE UPDATE OF role, ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile()%')
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND t.tgname = 'guard_provider_profile' AND NOT t.tgisinternal), false)
    AND COALESCE((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_provider_profile()')), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.guard_provider_profile()')) LIKE '%IF auth.uid() IS NOT NULL%'
             AND pg_get_functiondef(to_regprocedure('private.guard_provider_profile()')) LIKE '%OLD.role NOT IN (''customer'', ''admin'')%'
             AND pg_get_functiondef(to_regprocedure('private.guard_provider_profile()')) LIKE '%NEW.role IS DISTINCT FROM OLD.role OR NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until%'
             AND pg_get_functiondef(to_regprocedure('private.guard_provider_profile()')) LIKE '%RAISE EXCEPTION ''PROVIDER_LOCKED''%', false)
    AND NOT COALESCE((SELECT bool_or(has_function_privilege(r.n, p.oid, 'EXECUTE')) FROM pg_proc p, (VALUES ('anon'), ('authenticated'), ('service_role')) r(n) WHERE p.oid IN (to_regprocedure('private.guard_provider_profile()'), to_regprocedure('private.admin_audit_forget_user()'), to_regprocedure('private.admin_audit_scrub_user(uuid)'), to_regprocedure('private.admin_ua_platform(text)'), to_regprocedure('private.admin_would_leave_no_admin(uuid)'))), true)
    AND NOT COALESCE((SELECT bool_or(a.grantee <> p.proowner) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid IN (to_regprocedure('private.guard_provider_profile()'), to_regprocedure('private.admin_audit_forget_user()'), to_regprocedure('private.admin_audit_scrub_user(uuid)'), to_regprocedure('private.admin_ua_platform(text)'), to_regprocedure('private.admin_would_leave_no_admin(uuid)'))), true)
  -- No function in public / private sets the request.jwt settings: the lock's "no user JWT = system context" test relies on it (s7 of the slice-0 catalog probe: none).
  UNION ALL SELECT '20261270_admin_users_audit_lock','no function in public / private sets request.jwt settings (the provider lock treats auth.uid() IS NULL as system context)',
    NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname IN ('public', 'private') AND ((p.prosrc ILIKE '%set_config%' AND p.prosrc ILIKE '%request.jwt%') OR p.prosrc ~* 'set\s+(local\s+)?request\.jwt'))
  UNION ALL SELECT '20261270_admin_users_audit_lock','six admin functions: DEFINER, owner postgres, search_path empty, EXECUTE for authenticated ONLY (no anon, no PUBLIC, no service_role), admin gate first; the refusal codes are in the bodies; the writers audit; the card carries both report counters; find_users escapes LIKE and returns the full e-mail',
    COALESCE((SELECT count(*) = 6 AND bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                    AND position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN pg_get_functiondef(p.oid)) > 0)
                    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_audit_recent(integer)'), to_regprocedure('public.admin_find_users(text)'), to_regprocedure('public.admin_recent_signups(integer)'), to_regprocedure('public.admin_user_card(uuid)'), to_regprocedure('public.admin_set_user_role(uuid,text)'), to_regprocedure('public.admin_set_user_blocked(uuid,text)'))), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%''BAD_ROLE''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%''GUEST_TARGET''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%''PROVIDER_LOCKED''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%''SELF_DEMOTE''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%private.admin_would_leave_no_admin(p_user_id)%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%INSERT INTO private.admin_audit%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)')) LIKE '%LAST_ADMIN%', false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.admin_would_leave_no_admin(uuid)')) LIKE '%FOR UPDATE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%''SELF''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%''ADMIN''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%''PROVIDER''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%''GUEST_TARGET''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%BAD_DURATION%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%TIMESTAMPTZ ''2999-01-01 00:00:00+00''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_user_blocked(uuid,text)')) LIKE '%INSERT INTO private.admin_audit%'
             AND pg_get_functiondef(to_regprocedure('public.admin_user_card(uuid)')) LIKE '%''reports_against''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_user_card(uuid)')) LIKE '%''reports_filed''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_user_card(uuid)')) NOT LIKE '%''user_agent''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%ESCAPE ''\\''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%''email'', u.email%', false)

  -- 20261271: Admin redesign slice 0 file a (the partner kill switch). Registered ahead of the apply; RED UNTIL IT RUNS.
  -- One count, one owner: this file adds one policy to each of nine tables, so every verify token that counted policies on eatery_partners,
  -- dealers, vehicles, towing_companies, driving_schools, properties, dovec_projects, hotels or partner_booking_requests was RETIRED in the same
  -- commit (their named-policy checks stay). The tokens below own the new policies; the apply's own assertion block prints each table's full
  -- policy set and proves it grew by exactly one.
  UNION ALL SELECT '20261271_admin_partner_switch','private.partner_off: RLS on, 0 policies, no privilege for anon / authenticated / service_role / PUBLIC (table + columns), no foreign key, the 8 columns, the five CHECK names, kind CHECK names the 10 kinds and neither home_services nor pets; partner_off_forget_user swallows its own errors',
    to_regclass('private.partner_off') IS NOT NULL
    AND COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.partner_off')), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'private' AND tablename = 'partner_off') = 0
    AND NOT COALESCE((SELECT bool_or(a.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a WHERE c.oid = to_regclass('private.partner_off')), false)
    AND NOT COALESCE((SELECT bool_or(x.grantee = ANY (ARRAY[(SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'), (SELECT oid FROM pg_roles WHERE rolname = 'service_role'), 0::oid]))
                        FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.partner_off') AND a.attacl IS NOT NULL), false)
    AND NOT COALESCE(has_table_privilege('anon', to_regclass('private.partner_off'), 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', to_regclass('private.partner_off'), 'SELECT,INSERT,UPDATE,DELETE')
                  OR has_table_privilege('service_role', to_regclass('private.partner_off'), 'SELECT,INSERT,UPDATE,DELETE'), true)
    AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = to_regclass('private.partner_off') OR confrelid = to_regclass('private.partner_off')))
    AND COALESCE((SELECT string_agg(attname, ',' ORDER BY attnum) = 'kind,ref,off,off_since,off_by,on_at,on_by,on_via' FROM pg_attribute WHERE attrelid = to_regclass('private.partner_off') AND attnum > 0 AND NOT attisdropped), false)
    AND COALESCE((SELECT count(*) = 5 FROM pg_constraint WHERE conrelid = to_regclass('private.partner_off') AND conname IN ('partner_off_pkey', 'partner_off_kind_check', 'partner_off_ref_check', 'partner_off_on_via_check', 'partner_off_state_check')), false)
    AND COALESCE((SELECT pg_get_constraintdef(oid) LIKE '%eatery%' AND pg_get_constraintdef(oid) LIKE '%dealer%' AND pg_get_constraintdef(oid) LIKE '%towing%' AND pg_get_constraintdef(oid) LIKE '%driving_school%'
                         AND pg_get_constraintdef(oid) LIKE '%estate_agency%' AND pg_get_constraintdef(oid) LIKE '%hotel%' AND pg_get_constraintdef(oid) LIKE '%dovec%' AND pg_get_constraintdef(oid) LIKE '%north_houses%'
                         AND pg_get_constraintdef(oid) LIKE '%alasia_dorm%' AND pg_get_constraintdef(oid) LIKE '%velesbit%'
                         AND pg_get_constraintdef(oid) NOT LIKE '%home_services%' AND pg_get_constraintdef(oid) NOT LIKE '%pets%'
                    FROM pg_constraint WHERE conrelid = to_regclass('private.partner_off') AND conname = 'partner_off_kind_check'), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(oid) LIKE '%AFTER DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.partner_off_forget_user()%' AND tgenabled <> 'D')
                    FROM pg_trigger WHERE tgrelid = to_regclass('public.profiles') AND tgname = 'partner_off_forget_user' AND NOT tgisinternal), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('private.partner_off_forget_user()')) LIKE '%EXCEPTION WHEN OTHERS%' AND pg_get_functiondef(to_regprocedure('private.partner_off_forget_user()')) LIKE '%RAISE LOG%', false)
  UNION ALL SELECT '20261271_admin_partner_switch','private.partner_off_refs(text): DEFINER, STABLE, owner postgres, search_path empty, reads off rows only; EXECUTE for anon + authenticated and NO ONE else (no PUBLIC, no service_role: the policies run as anon / authenticated); both have USAGE on schema private; helpers partner_ref_exists / order guard / scrub: no client EXECUTE',
    COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'text[]'::regtype
                     AND pg_get_functiondef(p.oid) LIKE '%FROM private.partner_off po%' AND pg_get_functiondef(p.oid) LIKE '%po.kind = p_kind AND po.off%'
                FROM pg_proc p WHERE p.oid = to_regprocedure('private.partner_off_refs(text)')), false)
    AND COALESCE(has_function_privilege('anon', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE')
             AND NOT has_function_privilege('service_role', to_regprocedure('private.partner_off_refs(text)'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('private.partner_off_refs(text)') AND a.grantee = 0), false)
    AND COALESCE(has_schema_privilege('anon', 'private', 'USAGE') AND has_schema_privilege('authenticated', 'private', 'USAGE'), false)
    AND NOT COALESCE((SELECT bool_or(has_function_privilege(r.n, p.oid, 'EXECUTE')) FROM pg_proc p, (VALUES ('anon'), ('authenticated'), ('service_role')) r(n)
                       WHERE p.oid IN (to_regprocedure('private.partner_ref_exists(text,text)'), to_regprocedure('private.partner_off_forget_user()'), to_regprocedure('private.eatery_order_partner_off_guard()'))), true)
    AND COALESCE((SELECT count(*) = 3 FROM pg_proc p WHERE p.oid IN (to_regprocedure('private.partner_ref_exists(text,text)'), to_regprocedure('private.partner_off_forget_user()'), to_regprocedure('private.eatery_order_partner_off_guard()'))), false)
  -- The hide: one RESTRICTIVE SELECT policy partner_off_hide per parent table, anon + authenticated, reading the off list of that table's kind and bypassed by admins only
  -- (no is_previewer anywhere: the reuse contract of 20261255 counts those). No policy of this file on a child table; none permissive.
  UNION ALL SELECT '20261271_admin_partner_switch','partner_off_hide: one RESTRICTIVE SELECT policy (anon + authenticated, USING only) on each of the 8 parent tables, each reading private.partner_off_refs of its own kind (eatery, dealer, dealer, towing, driving_school, estate_agency, dovec, hotel) and is_admin(), none mentioning is_previewer; RLS on; none on a child table; no policy of this file is permissive',
    COALESCE((SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN (to_regclass('public.eatery_partners'), to_regclass('public.dealers'), to_regclass('public.vehicles'), to_regclass('public.towing_companies'),
                                                                          to_regclass('public.driving_schools'), to_regclass('public.properties'), to_regclass('public.dovec_projects'), to_regclass('public.hotels'))), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''eatery''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dealers' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''dealer''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'vehicles' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''dealer''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'towing_companies' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''towing''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'driving_schools' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''driving_school''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'properties' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''estate_agency''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'dovec_projects' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''dovec''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hotels' AND policyname = 'partner_off_hide' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND with_check IS NULL AND qual LIKE '%partner_off_refs(''hotel''%' AND qual LIKE '%is_admin()%' AND qual NOT LIKE '%is_previewer%') = 1
    AND (SELECT count(*) FROM pg_policies WHERE policyname = 'partner_off_hide') = 8
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname IN ('partner_off_hide', 'pbr_partner_off') AND permissive <> 'RESTRICTIVE')
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE qual LIKE '%partner_off_refs%' AND policyname <> 'partner_off_hide')
  UNION ALL SELECT '20261271_admin_partner_switch','pbr_partner_off: RESTRICTIVE INSERT for anon + authenticated on partner_booking_requests, WITH CHECK refuses north_houses while its off list names it; the four earlier pbr_* policies are untouched (insert authenticated, select admin, update / delete restrictive false)',
    COALESCE((SELECT permissive = 'RESTRICTIVE' AND cmd = 'INSERT' AND roles::text[] @> ARRAY['anon','authenticated']::text[] AND cardinality(roles) = 2 AND qual IS NULL
                     AND with_check LIKE '%partner_off_refs(''north_houses''%' AND with_check LIKE '%north_houses%' AND with_check LIKE '%IS DISTINCT FROM%'
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname = 'pbr_partner_off'), false)
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND policyname IN ('pbr_insert_authenticated', 'pbr_no_delete', 'pbr_no_update', 'pbr_select_admin')) = 4
    AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_booking_requests' AND permissive = 'PERMISSIVE') = 2
  -- The FULL policy set of the eight tables whose count tokens 20261271 retired. It OWNS the totals and the RESTRICTIVE name sets that the eatery_partners / dealers / vehicles /
  -- driving_schools / hotels / properties / dovec_projects / partner_booking_requests tokens retired (one count, one owner). Each total is the retired value + 1
  -- (eatery_partners 2, dealers 3, vehicles 9, driving_schools 1, hotels 1, properties 8, dovec_projects 1, partner_booking_requests 4); dealers / vehicles
  -- also carry the 20261254 additions (+1 / +2) once that file is applied. A mismatch prints the table, its count and its RESTRICTIVE names in this row's description.
  UNION ALL SELECT '20261271_admin_partner_switch',
    'full policy sets on the 8 tables with a retired set: total = the retired count + 1, RESTRICTIVE name set exact (eatery_partners 3, dealers 4 (+1 with 20261254), vehicles 10 (+2), driving_schools 2, hotels 2, properties 9, dovec_projects 2, partner_booking_requests 5)'
      || COALESCE(string_agg(' | MISMATCH ' || m.t || ': ' || m.got_n || ' policies (want ' || m.want_n || '), RESTRICTIVE [' || array_to_string(m.got_r, ',') || '] (want [' || array_to_string(m.want_r, ',') || '])', '' ORDER BY m.t) FILTER (WHERE NOT m.ok), ''),
    COALESCE(bool_and(m.ok), false) AND count(*) = 8
    FROM (
      SELECT w.t, w.want_n, w.want_r, g.got_n, g.got_r, g.got_n = w.want_n AND g.got_r IS NOT DISTINCT FROM w.want_r AS ok
        FROM (SELECT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261254_rental_only.sql') AS rental) k,
        LATERAL (VALUES
          ('eatery_partners', 3, ARRAY['partner_off_hide']::text[]),
          ('dealers', 4 + k.rental::int, CASE WHEN k.rental THEN ARRAY['dealers_rental_only', 'partner_off_hide'] ELSE ARRAY['partner_off_hide'] END),
          ('vehicles', 10 + 2 * k.rental::int, CASE WHEN k.rental THEN ARRAY['partner_off_hide', 'vehicles_hide_photoless', 'vehicles_hide_reported', 'vehicles_private_posting_paused', 'vehicles_rental_only']
                                                    ELSE ARRAY['partner_off_hide', 'vehicles_hide_photoless', 'vehicles_hide_reported'] END),
          ('driving_schools', 2, ARRAY['partner_off_hide']),
          ('hotels', 2, ARRAY['partner_off_hide']),
          ('properties', 9, ARRAY['no_anon_delete_properties', 'no_anon_insert_properties', 'no_anon_update_properties', 'partner_off_hide', 'props_hide_photoless_novest']),
          ('dovec_projects', 2, ARRAY['partner_off_hide']),
          ('partner_booking_requests', 5, ARRAY['pbr_no_delete', 'pbr_no_update', 'pbr_partner_off'])
        ) w(t, want_n, want_r)
        CROSS JOIN LATERAL (
          SELECT (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = w.t)::int AS got_n,
                 COALESCE((SELECT array_agg(policyname::text ORDER BY policyname COLLATE "C") FROM pg_policies WHERE schemaname = 'public' AND tablename = w.t AND permissive = 'RESTRICTIVE'), ARRAY[]::text[]) AS got_r
        ) g
    ) m
  UNION ALL SELECT '20261271_admin_partner_switch','search_content stays SECURITY INVOKER (an OFF partner drops out of search through RLS); the eatery order guard: BEFORE INSERT FOR EACH ROW on eatery_orders, DEFINER, search_path empty, raises PARTNER_OFF from the eatery off list',
    COALESCE((SELECT NOT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.search_content(text,double precision,double precision)')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(tgenabled <> 'D' AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT ON public.eatery_orders FOR EACH ROW EXECUTE FUNCTION private.eatery_order_partner_off_guard()%')
                    FROM pg_trigger WHERE tgrelid = to_regclass('public.eatery_orders') AND tgname = 'eatery_orders_partner_off' AND NOT tgisinternal), false)
    AND COALESCE((SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""'] AND pg_get_functiondef(p.oid) LIKE '%private.partner_off_refs(''eatery'') @> ARRAY[NEW.partner_id::text]%' AND pg_get_functiondef(p.oid) LIKE '%RAISE EXCEPTION ''PARTNER_OFF''%'
                    FROM pg_proc p WHERE p.oid = to_regprocedure('private.eatery_order_partner_off_guard()')), false)
  UNION ALL SELECT '20261271_admin_partner_switch','partner_switches(): DEFINER, STABLE, search_path empty, returns exactly the four code-partner keys; EXECUTE for anon + authenticated + service_role, no PUBLIC. Four admin functions: DEFINER, owner postgres, search_path empty, EXECUTE for authenticated ONLY, admin gate first; refusal codes, the atomic OFF upsert, the row-locked 5-minute undo and the audit are in the bodies',
    COALESCE((SELECT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""']
                     AND pg_get_functiondef(p.oid) LIKE '%''north_houses''%' AND pg_get_functiondef(p.oid) LIKE '%''alasia_dorm''%' AND pg_get_functiondef(p.oid) LIKE '%''velesbit''%' AND pg_get_functiondef(p.oid) LIKE '%''dovec''%'
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.partner_switches()')), false)
    AND COALESCE(has_function_privilege('anon', to_regprocedure('public.partner_switches()'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('public.partner_switches()'), 'EXECUTE')
             AND has_function_privilege('service_role', to_regprocedure('public.partner_switches()'), 'EXECUTE')
             AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure('public.partner_switches()') AND a.grantee = 0), false)
    AND COALESCE((SELECT count(*) = 4 AND bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                    AND position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN pg_get_functiondef(p.oid)) > 0)
                    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_partner_directory()'), to_regprocedure('public.admin_partner_listings(text,text)'), to_regprocedure('public.admin_set_partner_off(text,text)'), to_regprocedure('public.admin_undo_partner_off(text,text)'))), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%''LOCKED_KIND''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%''BAD_KIND''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%''NOT_FOUND''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%''ALREADY_OFF''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%WHERE NOT po.off%'
             AND pg_get_functiondef(to_regprocedure('public.admin_set_partner_off(text,text)')) LIKE '%INSERT INTO private.admin_audit%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%FOR UPDATE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%''UNDO_EXPIRED''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%''NOT_OFF''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%interval ''5 minutes''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%on_via = ''undo''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_undo_partner_off(text,text)')) LIKE '%INSERT INTO private.admin_audit%'
             AND pg_get_functiondef(to_regprocedure('public.admin_partner_directory()')) LIKE '%''home_services''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_partner_directory()')) LIKE '%''pets''%', false)
  -- Admin redesign slice 0 file c (20261272). Registered ahead of the apply; RED UNTIL IT RUNS. No notification writer: the 1066_notification_type writer count is NOT changed (the client sends the author message after commit).
  UNION ALL SELECT '20261272_admin_search_moderation','admin_global_search + admin_moderate_report: DEFINER, owner postgres, search_path empty for search and exactly public, pg_temp for moderation (its UPDATEs fire legacy invoker triggers that read an unqualified profiles), EXECUTE for authenticated ONLY (no anon, no PUBLIC, no service_role), admin gate first, no dynamic SQL; search reuses admin_find_users / admin_partner_directory, escapes LIKE and is read-only',
    COALESCE((SELECT count(*) = 2 AND bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = CASE WHEN p.oid = to_regprocedure('public.admin_moderate_report(uuid,text,text)') THEN ARRAY['search_path=public, pg_temp'] ELSE ARRAY['search_path=""'] END AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                    AND position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN pg_get_functiondef(p.oid)) > 0
                    AND pg_get_functiondef(p.oid) !~* '\mexecute\M')
                    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_global_search(text)'), to_regprocedure('public.admin_moderate_report(uuid,text,text)'))), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_global_search(text)')) LIKE '%public.admin_find_users(v_q)%'
             AND pg_get_functiondef(to_regprocedure('public.admin_global_search(text)')) LIKE '%public.admin_partner_directory()%'
             AND position('ESCAPE ''\''' IN pg_get_functiondef(to_regprocedure('public.admin_global_search(text)'))) > 0
             AND pg_get_functiondef(to_regprocedure('public.admin_global_search(text)')) !~* '(insert|update|delete) ', false)
  UNION ALL SELECT '20261272_admin_search_moderation','admin_moderate_report: one transaction (content, ban, every pending report on the item, audit); resolved_by = auth.uid() and no argument names who resolved; a report that is no longer pending is refused for every action; the ban refusals (SELF, ADMIN, GUEST_TARGET, PROVIDER_LOCKED) come after the hide so they roll it back; listings through admin_set_listing_hidden; profile reports dismiss-only; writes no notification',
    COALESCE(pg_get_function_arguments(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) = 'p_report_id uuid, p_action text, p_ban_duration text DEFAULT NULL::text'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%resolved_by = auth.uid()%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%INSERT INTO private.admin_audit%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%PERFORM public.admin_set_listing_hidden(v_cid, v_hide)%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%FOR UPDATE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''ALREADY_RESOLVED''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''UNSUPPORTED_TYPE''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''CONTENT_GONE''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''NO_AUTHOR''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''BAD_ACTION''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''BAD_DURATION''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''SELF''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''ADMIN''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''GUEST_TARGET''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) LIKE '%''PROVIDER_LOCKED''%'
             AND pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)')) !~* '(insert_notification|notifications)', false)

  -- 20261278: Admin redesign slice 4b. Registered ahead of the apply; RED UNTIL IT RUNS. No notification writer: the 1066_notification_type writer count is NOT changed.
  -- One count, one owner: the 20261270 token 'six admin functions' still owns the three functions' DEFINER / owner / search_path / EXECUTE / admin-gate / keys; this token only ADDS full_name and profile_completed_at
  -- (behaviour-only CREATE OR REPLACE, identical signatures) and re-reads the ACL, derived. Nothing here counts the profiles BEFORE UPDATE triggers: no older token does either (the 20261270 file prints the order).
  UNION ALL SELECT '20261278_admin_users_role_guard','the three user views carry full_name and profile_completed_at (raw, information only); find_users searches full_name with the same escape, 2-character floor and LIMIT 25 and reads no phone; recent_signups orders by auth.users.created_at (never by profile_completed_at); EXECUTE for authenticated ONLY (derived)',
    COALESCE((SELECT count(*) = 3 AND bool_and(p.prosecdef AND p.provolatile = 's' AND p.proconfig @> ARRAY['search_path=""'] AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                    AND pg_get_functiondef(p.oid) LIKE '%''full_name'', %' AND pg_get_functiondef(p.oid) LIKE '%''profile_completed_at'', %'
                    AND pg_get_functiondef(p.oid) NOT LIKE '%signed_up_at%')
                    FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.admin_find_users(text)'), to_regprocedure('public.admin_recent_signups(integer)'), to_regprocedure('public.admin_user_card(uuid)'))), false)
    AND COALESCE(pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%p.full_name ILIKE v_pat ESCAPE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%p.display_name ILIKE v_pat ESCAPE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%u.email ILIKE v_pat ESCAPE%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%char_length(v_q) < 2%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) LIKE '%LIMIT 25%'
             AND pg_get_functiondef(to_regprocedure('public.admin_find_users(text)')) NOT LIKE '%p.phone%'
             AND pg_get_functiondef(to_regprocedure('public.admin_recent_signups(integer)')) LIKE '%ORDER BY u.created_at DESC, u.id DESC%'
             AND pg_get_functiondef(to_regprocedure('public.admin_recent_signups(integer)')) LIKE '%ORDER BY x.created_at DESC, x.id DESC%'
             AND pg_get_functiondef(to_regprocedure('public.admin_recent_signups(integer)')) NOT LIKE '%COALESCE(p.profile_completed_at%'
             AND pg_get_functiondef(to_regprocedure('public.admin_recent_signups(integer)')) LIKE '%WHERE NOT u.is_anonymous%', false)
  UNION ALL SELECT '20261278_admin_users_role_guard','admin-role guard: private.guard_admin_role_change is SECURITY INVOKER (a DEFINER one never fires), owner postgres, search_path empty, no EXECUTE for any client role; trigger BEFORE UPDATE OF role FOR EACH ROW, enabled, sorts before guard_provider_profile and guard_profile_ban; refuses only a role change to or from admin by current_user authenticated / anon (ADMIN_ROLE_VIA_RPC); guard_provider_profile unchanged; no permissive INSERT / ALL policy on profiles',
    COALESCE((SELECT count(*) = 1 AND bool_and(NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'trigger'::regtype
                    AND pg_get_functiondef(p.oid) LIKE '%NEW.role IS DISTINCT FROM OLD.role%'
                    AND pg_get_functiondef(p.oid) LIKE '%current_user IN (''authenticated'', ''anon'')%'
                    AND pg_get_functiondef(p.oid) LIKE '%RAISE EXCEPTION ''ADMIN_ROLE_VIA_RPC''%'
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee <> p.proowner))
                    FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_admin_role_change()')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 8) = 0
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE UPDATE OF role ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_role_change()%')
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND t.tgname = 'guard_admin_role_change' AND NOT t.tgisinternal), false)
    AND COALESCE((SELECT bool_and('guard_admin_role_change' < t.tgname) FROM pg_trigger t
                   WHERE t.tgrelid = to_regclass('public.profiles') AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 16) = 16
                     AND t.tgname IN ('guard_provider_profile', 'guard_profile_ban')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(pg_get_triggerdef(t.oid) LIKE '%BEFORE UPDATE OF role, ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile()%' AND t.tgenabled <> 'D')
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND t.tgname = 'guard_provider_profile' AND NOT t.tgisinternal), false)
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL'))
  -- 20261278: the SECURITY DEFINER functions in public / private whose prosrc (body only; pg_get_functiondef would carry comments) writes profiles.role are EXACTLY public.admin_set_user_role.
  -- The shape: UPDATE [ONLY] [public.]profiles [[AS] alias] SET role = ..., SET (.., role, ..) = ..., or dynamic SQL (EXECUTE naming profiles and role); same regex as the v_rw constant in the migration's assertion block.
  -- A DEFINER writer runs as its owner, so guard_admin_role_change (current_user IN authenticated / anon) never sees it: a second one is a second door past the guard and must be reviewed, then added here.
  -- Derived (a sorted set, not a count); the label prints the actual set. Names only, no user data. RED UNTIL 20261270 + 20261278 are applied; guard_admin_role_change and the self-test DO blocks do not match (the first has no UPDATE of profiles, DO blocks are not in pg_proc).
  UNION ALL SELECT '20261278_admin_users_role_guard','the SECURITY DEFINER functions that write profiles.role are exactly public.admin_set_user_role; actual: '
      || COALESCE((SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname || '.' || p.proname)
                     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE p.prosecdef AND p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ~* '\mupdate\s+(only\s+)?(public\.)?"?profiles"?(\s+(as\s+)?\w+)?\s+set\s+(\(\s*[^)]*\mrole\M|[^;]*\mrole\s*=)|\mexecute\M[^;]*(\mprofiles\M[^;]*\mrole\M|\mrole\M[^;]*\mprofiles\M)'), 'none'),
    COALESCE((SELECT array_agg(n.nspname || '.' || p.proname ORDER BY n.nspname || '.' || p.proname)
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE p.prosecdef AND p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ~* '\mupdate\s+(only\s+)?(public\.)?"?profiles"?(\s+(as\s+)?\w+)?\s+set\s+(\(\s*[^)]*\mrole\M|[^;]*\mrole\s*=)|\mexecute\M[^;]*(\mprofiles\M[^;]*\mrole\M|\mrole\M[^;]*\mprofiles\M)')
      IS NOT DISTINCT FROM ARRAY['public.admin_set_user_role']::text[], false)

  -- 20261279: an admin's profile row cannot be deleted through the app API. Registered ahead of the apply; RED UNTIL IT RUNS. No notification writer: the 1066_notification_type writer count is NOT changed.
  -- One count, one owner: no older token counts the profiles BEFORE DELETE triggers or the DELETE policies (0922 counts SELECT/ALL, 20261278 counts INSERT/ALL), so nothing is bumped or retired by this file; the two tokens below are the owners (20261280 later retired the policy-set one and owns that count).
  UNION ALL SELECT '20261279_admin_profile_delete_guard','admin-profile delete guard: private.guard_admin_profile_delete is SECURITY INVOKER (a DEFINER one never fires), owner postgres, search_path empty, no EXECUTE for any client role; trigger BEFORE DELETE FOR EACH ROW, enabled, the ONLY BEFORE DELETE trigger on profiles; refuses a delete of a role = admin row by current_user authenticated / anon (ADMIN_PROFILE_DELETE); delete_own_account stays SECURITY DEFINER owned by postgres',
    COALESCE((SELECT count(*) = 1 AND bool_and(NOT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] AND p.prorettype = 'trigger'::regtype
                    AND pg_get_functiondef(p.oid) LIKE '%OLD.role IS NOT DISTINCT FROM ''admin''%'
                    AND pg_get_functiondef(p.oid) LIKE '%current_user IN (''authenticated'', ''anon'')%'
                    AND pg_get_functiondef(p.oid) LIKE '%RAISE EXCEPTION ''ADMIN_PROFILE_DELETE''%'
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee <> p.proowner))
                    FROM pg_proc p WHERE p.oid = to_regprocedure('private.guard_admin_profile_delete()')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND (t.tgtype & 1) <> 0 AND (t.tgtype & 2) <> 0 AND (t.tgtype & 8) <> 0 AND (t.tgtype & 4) = 0 AND (t.tgtype & 16) = 0
                    AND pg_get_triggerdef(t.oid) LIKE '%BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()%')
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND t.tgname = 'guard_admin_profile_delete' AND NOT t.tgisinternal), false)
    AND COALESCE((SELECT count(*) = 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND NOT t.tgisinternal AND (t.tgtype & 2) = 2 AND (t.tgtype & 8) = 8), false)
    AND COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_own_account()')), false)
  -- 20261279's second token (the DELETE / ALL policy set was exactly the two the repo recorded) is RETIRED by 20261280, which drops "admin delete all": one count, one owner, so the 20261280 token below owns the set. The 20261279 trigger token above stays (the trigger is kept as a backup).
  -- 20261280: "admin delete all" dropped and DELETE revoked from anon / authenticated on public.profiles. Registered ahead of the apply; RED UNTIL IT RUNS. No notification writer: the 1066_notification_type writer count is NOT changed.
  -- Policy set: derived (a sorted string; the label prints the actual set). A permissive third policy or a FOR ALL is another way to delete a profile row and has to be looked at.
  UNION ALL SELECT '20261280_remove_admin_delete_all','profiles DELETE / ALL policies are exactly: no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated] ("admin delete all" is gone); actual: '
      || COALESCE((SELECT count(*)::text || ' = ' || string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname)
                     FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL')), 'none'),
    COALESCE((SELECT string_agg(policyname || ' [' || permissive || ' ' || cmd || ' TO ' || array_to_string(roles, ',') || ']', '; ' ORDER BY policyname)
                FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND cmd IN ('DELETE', 'ALL'))
      IS NOT DISTINCT FROM 'no_anon_delete_profiles [RESTRICTIVE DELETE TO authenticated]', false)
  -- Grants: has_table_privilege resolves PUBLIC and inherited grants, so it answers for the role as it really is; the relacl half names every holder. A missing grant creates no named object, so section G cannot see it: this token is the owner.
  UNION ALL SELECT '20261280_remove_admin_delete_all','profiles DELETE privilege: anon and authenticated lack it (has_table_privilege resolves PUBLIC and inherited grants), no PUBLIC grant in relacl, service_role keeps it; RLS stays on; the 20261279 trigger is still there; actual DELETE holders in relacl: '
      || COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END)
                     FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = to_regclass('public.profiles') AND a.privilege_type = 'DELETE'), 'none'),
    COALESCE(NOT has_table_privilege('anon', 'public.profiles', 'DELETE'), false)
    AND COALESCE(NOT has_table_privilege('authenticated', 'public.profiles', 'DELETE'), false)
    AND COALESCE(has_table_privilege('service_role', 'public.profiles', 'DELETE'), false)
    AND NOT EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = to_regclass('public.profiles') AND a.privilege_type = 'DELETE' AND a.grantee = 0)
    AND COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.profiles')), false)
    AND COALESCE((SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND pg_get_triggerdef(t.oid) LIKE '%BEFORE DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_admin_profile_delete()%')
                    FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.profiles') AND t.tgname = 'guard_admin_profile_delete' AND NOT t.tgisinternal), false)
  -- 20261281: delete_own_account() refuses the LAST admin (LAST_ADMIN, P0001). Behaviour-only CREATE OR REPLACE, so no named object appears: this token is the owner. Registered ahead of the apply; RED UNTIL IT RUNS. No notification writer: the 1066_notification_type writer count is NOT changed.
  -- pg_get_functiondef returns the comments too, so every anchor is a code SHAPE (a call with its argument, a quoted RAISE), never a bare word. Each negative is paired with a positive: 'still ends at auth.users' is the positive of 'no FROM appointments' (1004_appointments_removal keeps its own copy of that pair; this one adds the guard).
  -- Reading: pg_get_functiondef + pg_proc (proconfig renders as {"search_path=public, auth"}). The guard must come BEFORE the first DELETE FROM, or a refused admin would already have lost rows.
  UNION ALL SELECT '20261281_last_admin_delete_guard','delete_own_account(): guard private.admin_would_leave_no_admin(auth.uid()) + RAISE EXCEPTION ''LAST_ADMIN'' present and before the first DELETE; still SECURITY DEFINER, owner postgres, search_path public, auth, returns void; still ends at DELETE FROM auth.users; no FROM appointments; EXECUTE for authenticated unchanged',
    COALESCE((SELECT count(*) = 1 AND bool_and(
                    p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, auth'] AND p.prorettype = 'void'::regtype
                AND pg_get_functiondef(p.oid) LIKE '%IF v_role IS NOT DISTINCT FROM ''admin'' AND private.admin_would_leave_no_admin(auth.uid()) THEN%'
                AND pg_get_functiondef(p.oid) LIKE '%RAISE EXCEPTION ''LAST_ADMIN'' USING ERRCODE = ''P0001''%'
                AND position('private.admin_would_leave_no_admin(auth.uid())' IN p.prosrc) > 0
                AND position('private.admin_would_leave_no_admin(auth.uid())' IN p.prosrc) < position('DELETE FROM' IN p.prosrc)
                AND pg_get_functiondef(p.oid) LIKE '%DELETE FROM auth.users%'
                AND pg_get_functiondef(p.oid) NOT LIKE '%FROM appointments%'
                AND has_function_privilege('authenticated', p.oid, 'EXECUTE'))
                FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_own_account()')), false)
  ) z

  UNION ALL
  -- ── 20261276: EVERY cron job has exactly one data_jobs row and every listed name is a scheduled job — DERIVED, here in QUERY 1 ──
  -- WHY HERE: supabase-migrate gates an apply on QUERY 1 only. The same rule has lived in QUERY 2 since 20261205 ('1205-Q2'), so 20261262
  -- (two jobs, no rows) applied green and 20261275 then rolled back on its own last check. The QUERY 2 row stays; this is the half the gate reads.
  -- READ ROLE: QUERY 1 is also run as supabase_read_only_user (supabase-migration-status). That role reads cron.job: the sealed
  -- supabase-readonly probe supabase/probe_cron_jobs_inventory.sql (run 48654622043, 2026-12-10, same role and endpoint) returned every
  -- job and its last run. Still guarded: has_table_privilege decides, every query_to_xml sits behind a CASE (evaluated in order), and a
  -- role that cannot read cron.job reads 'UNREADABLE ← FIX', a status of its own, never OK. query_to_xml keeps a missing data_jobs / pg_cron
  -- from killing this one-statement report. 1276-Q1-BEGIN
  SELECT 'H-version', '20261276_event_jobs_data_jobs',
         CASE WHEN to_regclass('public.data_jobs') IS NULL OR to_regclass('cron.job') IS NULL THEN 'every cron job has exactly one data_jobs row (data_jobs or pg_cron is absent)'
              WHEN NOT COALESCE((has_table_privilege(current_user, to_regclass('cron.job'), 'SELECT')
                                  AND (SELECT r.rolbypassrls OR r.rolsuper OR pg_has_role(current_user, c.relowner, 'MEMBER') FROM pg_roles r, pg_class c WHERE r.rolname = current_user AND c.oid = to_regclass('public.data_jobs'))), false) THEN 'every cron job has exactly one data_jobs row (this role cannot SELECT cron.job, or reads data_jobs through RLS: not checked)'
              ELSE coalesce(nullif(concat_ws('; ',
                     'uncovered: ' || (xpath('/row/n/text()', query_to_xml(
                       'SELECT string_agg(j.jobname, '', '' ORDER BY j.jobname) AS n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1',
                       false, true, '')))[1]::text,
                     'listed but absent: ' || (xpath('/row/n/text()', query_to_xml(
                       'SELECT string_agg(DISTINCT n, '', '' ORDER BY n) AS n FROM public.data_jobs d, unnest(d.cron_jobnames) AS n WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = n)',
                       false, true, '')))[1]::text), ''),
                   'every cron job has exactly one data_jobs row, and every listed name is a scheduled job') END,
         CASE WHEN to_regclass('public.data_jobs') IS NULL OR to_regclass('cron.job') IS NULL THEN 'MISSING'
              WHEN NOT COALESCE((has_table_privilege(current_user, to_regclass('cron.job'), 'SELECT')
                                  AND (SELECT r.rolbypassrls OR r.rolsuper OR pg_has_role(current_user, c.relowner, 'MEMBER') FROM pg_roles r, pg_class c WHERE r.rolname = current_user AND c.oid = to_regclass('public.data_jobs'))), false) THEN 'UNREADABLE ← FIX'
              WHEN (xpath('/row/n/text()', query_to_xml(
                     'SELECT count(*) AS n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1',
                     false, true, '')))[1]::text IS DISTINCT FROM '0'
                OR (xpath('/row/n/text()', query_to_xml(
                     'SELECT count(*) AS n FROM public.data_jobs d, unnest(d.cron_jobnames) AS n WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = n)',
                     false, true, '')))[1]::text IS DISTINCT FROM '0'
                THEN 'UNREGISTERED CRON JOB ← FIX'
              ELSE 'OK' END
  -- 1276-Q1-END

  UNION ALL
  -- ── I. RLS ENABLED — DERIVED over every table in `public`, not a name list ─
  --
  -- ⚠ REWRITTEN 2026-09-16. This section used to carry a hand-maintained
  --   `c.relname IN (...)` of 44 names, and a new table did not join it by being
  --   created — somebody had to remember. student_education (20261026) was missing for
  --   exactly that reason, and the ledger table has never been in it at all.
  --
  --   That is the failure this whole file argues against in the 0821 note: a check
  --   phrased as a remembered list has no red to go to. It goes green over the table
  --   nobody thought of, which is the only table the check was ever needed for. The
  --   privacy guard had the same shape and the same hole. So: enumerate what IS, and
  --   let the exceptions be the thing that has to be justified.
  --
  -- WHAT THE ROWS MEAN. RLS is the security boundary for this app, so in `public` the
  -- correct state is ON for every table we own, in three distinct cases:
  --   • USER DATA — profiles, reviews, questions, notifications, claim requests. OFF
  --     here is a customer reading another customer's row.
  --   • ADMIN-SEEDED DIRECTORIES — towing_companies, home_strip_pin, ad_banners,
  --     ad_modules, student_tasks, institutions, reserved_names, subjects. No user data,
  --     but public-read + admin-write-only is TRUE SOLELY BECAUSE RLS IS ON. OFF means
  --     world-writable. ad_banners and home_strip_pin are the sharpest: both render an
  --     outbound link and artwork on the FIRST SCREEN of the app, so an unauthenticated
  --     writer could put an arbitrary destination in front of every user, and it would
  --     look exactly like a campaign we sold.
  --   • WRITE-ONLY / LOG TABLES — contact_events is world-INSERTABLE by design and RLS
  --     is the only thing making it not also world-READABLE; push_log holds delivery
  --     history that RLS keeps off every signed-in customer.
  --
  -- EXTENSION-OWNED TABLES ARE EXCLUDED, derived from pg_depend rather than named:
  -- PostGIS's spatial_ref_sys and anything else an extension installs into public is not
  -- ours to police, and naming them would rebuild the list this rewrite removes.
  --
  -- THERE IS NO EXEMPTION LIST, deliberately. If a table legitimately needs RLS off,
  -- that is a decision worth seeing in the report every time rather than one worth
  -- hiding behind a name — and an exemption list is just the old list wearing a
  -- different hat, with the same blind spot for whatever nobody classified.
  SELECT 'I-rls-enabled', '-', c.relname,
         CASE WHEN c.relrowsecurity THEN 'ON' ELSE 'OFF ← FIX' END
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
                     WHERE d.classid = 'pg_class'::regclass
                       AND d.objid = c.oid
                       AND d.deptype = 'e')
)
-- ─── UNDO FILTER (20261268) ────────────────────────────────────────────────────────────────────────
-- After 20261268 (the undo of 20261264 + 20261266) is applied, those two files are NOT recorded and their objects are gone ON PURPOSE:
-- their rows are not required (they would all read MISSING and fail the apply of the undo itself). The condition is exactly "the ledger
-- records the undo AND does not record that file", so with 20261264 / 20261266 recorded every row counts as before, and once either is
-- applied again its rows are required again. The undone END STATE is asserted by the '20261268_undo_events_photos_security' H token.
, report_f AS (
  -- undo-filter:begin
  SELECT r.* FROM report r
   WHERE NOT (r.migration = '20261264_events_photos_security' AND (EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261268_undo_events_photos_security.sql') AND NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261264_events_photos_security.sql')))
     AND NOT (r.migration = '20261266_place_photo_changes' AND (EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261268_undo_events_photos_security.sql') AND NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261266_place_photo_changes.sql')))
  -- undo-filter:end
)
-- ─── THE VERDICT ROW ────────────────────────────────────────────────────────
-- Added 2026-08-30. Scanning ~700 rows by eye for `status <> 'OK'` is not an assertion,
-- and neither is "how many rows changed state since last time": a scoped query counting
-- headline objects reported 12 where this register carries ~47 for one slice, and the
-- gap read like a partial apply when it was a narrow query. Both failure modes are the
-- house rule — DERIVE what you assert, never eyeball it and never remember a count.
--
-- So the report now derives its own verdict and prints it as the FIRST row: either
-- "ALL n CHECKS PASS" or the number of problems, which are listed immediately below it.
-- READ THE TOP ROW. Do not count anything by hand.
SELECT section, migration, object, status FROM (
  SELECT 0 AS ord, 'Z-VERDICT' AS section, '-' AS migration,
         CASE WHEN s.n_bad = 0
              THEN 'ALL ' || s.n_all || ' CHECKS PASS'
              ELSE s.n_bad || ' PROBLEM(S) of ' || s.n_all || ' — listed immediately below'
         END AS object,
         CASE WHEN s.n_bad = 0 THEN 'OK' ELSE 'FAIL ← FIX' END AS status
    FROM (SELECT count(*) AS n_all,
                 count(*) FILTER (WHERE status NOT IN ('OK','ON')) AS n_bad
            FROM report_f) s
  UNION ALL
  SELECT 1, section, migration, object, status FROM report_f
) t
ORDER BY ord, (status IN ('OK','ON')) ASC, section, migration, object;  -- problems float to top


-- ═══════════════════════════════════════════════════════════════════════════
-- ═══ QUERY 2 / 5 — CRON JOBS — run alone ═══
-- ═══════════════════════════════════════════════════════════════════════════
-- Errors if pg_cron isn't installed (itself the finding). Expect 10 job rows present.
-- Existence is NOT enough: cron.job.active can be false, and a disabled job looks
-- identical to a healthy one from the application's side. purge-moderation-rejections
-- backs a 30-day retention promise published in BOTH terms copies (§8.2), so silently
-- inactive there is a broken written commitment, not a nagging warning.
SELECT e.m migration, e.o job,
       CASE WHEN EXISTS (SELECT 1 FROM cron.job WHERE jobname=e.o AND active) THEN 'OK'
            WHEN EXISTS (SELECT 1 FROM cron.job WHERE jobname=e.o)            THEN 'INACTIVE ← FIX'
            ELSE 'MISSING' END status
FROM (VALUES
  ('0705_job_postings_auto_expire','expire-job-postings'),
  ('0809_featured_expiry_reminder','featured-expiry-reminder'),
  ('0926_moderation_rejection_log','purge-moderation-rejections'),
  -- Backs "permanently removed 30 days later" in the policy. INACTIVE here is a broken
  -- written commitment, same as purge-moderation-rejections.
  ('1050_purge_soft_deleted_ugc','purge-soft-deleted-ugc'),
  -- 90-day retention on app_update_events. The table is a launch counter, not a permanent
  -- record; without this job it grows forever and quietly becomes a usage log. 03:33 UTC,
  -- clear of the three purges above it.
  ('1051_app_versions','purge-app-update-events'),
  -- 90-day retention on duty_push_runs (20261141): counts only, but still a log that must not grow forever.
  ('20261141_duty_push_runs','purge-duty-push-runs'),
  -- Araçlar (20261165): active → expired at 02:40 UTC. Visibility never waits for it (the read policy checks
  -- expires_at); INACTIVE here means owners never see "expired" and cannot renew.
  ('20261165_vehicles','expire-vehicles'),
  ('1093_checkins_google_places','purge-google-places-cache'),
  ('1093_checkins_google_places','google-places-refresh'),
  -- Re-created by 20261139 with a 60 s pg_net timeout (same schedule, Vault key, body); same for duty-push below.
  -- Replaces duty-notif-mtwf / -thu-sat / -sun (UTC, inline key). Ticks every 30 min; sends
  -- only when duty_push_due() says the TRNC-local slot is today's send time.
  ('1103_duty_push_famagusta','duty-push'),
  -- Hand-made from sync-novest/rotate-cron-to-vault.sql; re-created by 1106 with a 60 s pg_net
  -- timeout (the run takes ~12 s; the 5 s default logged every run as a timeout).
  ('1106_sync_novest_cron_timeout','sync-novest-morning'),
  ('1106_sync_novest_cron_timeout','sync-novest-evening'),
  -- Retention on eatery_orders (order proof): since 20261132 hourly at :40 (30 days real, 24 h TEST); schedule + command are the 1132 row below.
  ('20261125_eatery_orders','eatery-orders-retention'),
  -- 12-month retention on partner_booking_requests (20261148), 03:53 UTC daily; exact schedule + command are the 20261148 row below.
  ('20261148_partner_booking_requests_retention','purge-partner-booking-requests'),
  -- 90-day retention on oli_messages (20261163), 03:57 UTC daily; exact schedule + command are the 20261163 row below.
  ('20261163_oli_messages','purge-oli-messages'),
  -- Bandabuliya retention (20261185), 01:23 UTC daily; exact schedule + command are the 20261185 row below.
  ('20261185_marketplace_maintenance','marketplace-maintenance'),
  -- Bandabuliya photo review reminder (20261196), every 5 minutes; exact schedule + command are the 20261196 row below.
  ('20261196_marketplace_photo_review_reminder','marketplace-photo-review-reminder'),
  -- 90-day retention on onboarding_events (20261203), 03:37 UTC daily; exact schedule + command are the 20261203 row below.
  ('20261203_onboarding_events_retention','purge-onboarding-events'),
  -- 90-day retention on data_job_runs (20261205), 03:43 UTC daily.
  ('20261205_data_jobs','purge-data-job-runs'),
  -- Data jobs watchdog (20261211), minutes 14 and 44; exact schedule + command are the 20261211 row below.
  ('20261211_data_jobs_watchdog','data-jobs-watchdog'),
  -- Araç Kiralama Slice 2 (20261257): closes the finished months daily at 00:20 UTC; exact schedule + command are the 20261257 row below.
  ('20261257_rental_monthly','rental-monthly-close'),
  -- Admin redesign slice 0 (20261270): 12-month retention on private.admin_audit, 03:47 UTC daily; exact schedule + command are the 20261270 row below.
  ('20261270_admin_users_audit_lock','purge-admin-audit')
  -- Live Scores (1072): the six live-scores-* jobs are PAUSED by 20261090 (API-Sports account
  -- suspended, Berke 2026-10-06), so they are not expected active here. Re-enabling them is a
  -- deliberate act: put the six rows back in the same commit.
) e(m,o)

UNION ALL
-- ─── 1052: the reporter must be able to report on NOTHING BUT its own job ───
-- DERIVED FROM cron.job, never from a list written here: a remembered list goes green on
-- the one job somebody forgot to name. Every jobname on this server except its own is
-- checked against the function's definition.
-- ⚠ pg_get_functiondef() returns the COMMENTS too, so a comment inside that function that
-- mentioned a neighbouring job BY NAME would fail this — and the tempting fix would be to
-- delete the comment rather than the reference. The function's own header warns about it.
SELECT '1052_purge_status_reporter', 'app_update_events_purge_status: reports ONLY its own job',
       CASE
         WHEN to_regprocedure('public.app_update_events_purge_status()') IS NULL THEN 'MISSING'
         WHEN EXISTS (SELECT 1 FROM cron.job j
                       WHERE j.jobname IS DISTINCT FROM 'purge-app-update-events'
                         AND position(j.jobname in pg_get_functiondef(to_regprocedure('public.app_update_events_purge_status()'))) > 0)
           THEN 'LEAKS OTHER JOBS ← FIX'
         WHEN position('purge-app-update-events' in pg_get_functiondef(to_regprocedure('public.app_update_events_purge_status()'))) = 0
           THEN 'NAMES NO JOB ← FIX'
         ELSE 'OK' END

UNION ALL
-- ─── 1132 (command rewritten by 20261194, which owns it now): eatery-orders-retention is hourly at :40, deletes real orders after 30 days and TEST orders after 24 hours, clears push tokens after 12 hours, deletes PIN attempts after 7 days ───
SELECT '20261194_eatery_order_status_partner', 'eatery-orders-retention: schedule 40 * * * * and the exact command (30-day / 24-hour deletes + push token clear after 12 h + PIN attempts deleted after 7 days)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'eatery-orders-retention') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'eatery-orders-retention' AND active
                    AND schedule = '40 * * * *'
                    AND btrim(command) = 'DELETE FROM public.eatery_orders WHERE created_at < now() - interval ''30 days'' OR (is_test AND created_at < now() - interval ''24 hours'');
UPDATE public.eatery_orders SET notify_token = NULL, notify_lang = NULL WHERE created_at < now() - interval ''12 hours'' AND (notify_token IS NOT NULL OR notify_lang IS NOT NULL);
DELETE FROM private.eatery_pin_attempts WHERE at < now() - interval ''7 days''') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261148: purge-partner-booking-requests runs daily at 03:53 and calls the purge function ───
SELECT '20261148_partner_booking_requests_retention', 'purge-partner-booking-requests: schedule 53 3 * * * and the exact purge call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-partner-booking-requests') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-partner-booking-requests' AND active
                    AND schedule = '53 3 * * *'
                    AND btrim(command) = 'SELECT public.purge_partner_booking_requests()') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261163: purge-oli-messages runs daily at 03:57 and calls the purge function ───
SELECT '20261163_oli_messages', 'purge-oli-messages: schedule 57 3 * * * and the exact purge call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-oli-messages') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-oli-messages' AND active
                    AND schedule = '57 3 * * *'
                    AND btrim(command) = 'SELECT public.purge_oli_messages()') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261203: purge-onboarding-events runs daily at 03:37 and calls the purge function (default 90 days) ───
-- 1203-Q2-BEGIN
SELECT '20261203_onboarding_events_retention', 'purge-onboarding-events: schedule 37 3 * * * and the exact purge call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-onboarding-events') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-onboarding-events' AND active
                    AND schedule = '37 3 * * *'
                    AND btrim(command) = 'SELECT public.purge_onboarding_events()') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END
-- 1203-Q2-END

UNION ALL
-- ─── 20261228: live-scores-ktff every 15 minutes at off-minutes; POSTs the function with the Vault key, only when ktff_sync_due() ───
SELECT '20261228_live_scores_ktff', 'live-scores-ktff: schedule 7,22,37,52 * * * *, function URL, Vault key, due gate, no inline key',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'live-scores-ktff') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'live-scores-ktff' AND active
                    AND schedule = '7,22,37,52 * * * *'
                    AND command LIKE '%/functions/v1/live-scores-ktff%'
                    AND command LIKE '%vault.decrypted_secrets%novest_sync_key%'
                    AND command LIKE '%WHERE public.ktff_sync_due()%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261232: dovec-sync every 10 minutes, POSTs the function with the Vault key (no inline key) ───
-- 20261245 may pause dovec-sync for about two hours (switch it off, schedule and command untouched) and schedules a one-shot job
-- 'dovec-sync-resume' that switches it back on and removes itself. So an INACTIVE dovec-sync reads OK ONLY while exactly one active
-- dovec-sync-resume job with the re-activate + self-unschedule command exists. When that fallback is gone (it fired, or 20261246
-- removed it) the leniency ends by itself: an inactive dovec-sync with no resume job is red again.
-- The leniency also has a clock: the resume job fires 2-3 hours after 20261245 was applied, so a pause is only believed while
-- schema_migrations_applied says 20261245 was applied less than 3 h 30 min ago (30 min margin). If the job missed its minute
-- (pg_cron does not catch up) or its command errored and rolled back, the job stays and dovec-sync stays off: that now reads red
-- after the window instead of OK for a year. A missing ledger row gives NULL, which counts as "not recent" (red, never OK).
-- cron.job_run_details is not read here (QUERY 2 does not use it elsewhere), so a failed run is caught by the clock, not by status.
SELECT '20261232_dovec_cron', 'dovec-sync: schedule */10 * * * *, function URL, Vault key novest_sync_key, 60 s timeout, no inline key (active, or paused with its one-shot dovec-sync-resume still waiting)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-sync') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-sync'
                    AND schedule = '*/10 * * * *'
                    AND command LIKE '%/functions/v1/sync-dovec%'
                    AND command LIKE '%name = ''novest_sync_key''%'
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') IS DISTINCT FROM 1
              THEN 'WRONG SCHEDULE OR COMMAND ← FIX'
            WHEN (SELECT active FROM cron.job WHERE jobname = 'dovec-sync') THEN 'OK'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-sync-resume' AND active
                    AND command LIKE '%cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = ''dovec-sync''), active := true)%'
                    AND command LIKE '%cron.unschedule(''dovec-sync-resume'')%') = 1
                 AND COALESCE((SELECT applied_at FROM public.schema_migrations_applied WHERE filename = '20261245_dovec_sync_pause.sql')
                              > now() - interval '3 hours 30 minutes', false)
              THEN 'OK'
            ELSE 'dovec-sync IS OFF AND NOTHING WILL RESTART IT, OR ITS PAUSE WINDOW HAS PASSED (apply 20261246) ← FIX' END

UNION ALL
-- ─── 20261245: a dovec-sync-resume job may exist ONLY while dovec-sync is switched off ───
-- A resume job next to an ACTIVE dovec-sync is a leftover (its schedule names a day and month, so it would fire again in a year).
-- A resume job still present more than 3 h 30 min after 20261245 was applied did not fire (or errored and rolled back): red as STALE.
-- A missing ledger row gives NULL, which counts as past the window (red, never OK).
SELECT '20261245_dovec_sync_pause', 'dovec-sync-resume exists only while dovec-sync is inactive (a leftover next to an active dovec-sync is red)',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-sync-resume') THEN 'OK'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-sync-resume') = 1
                 AND (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-sync' AND NOT active) = 1
                 AND COALESCE((SELECT applied_at FROM public.schema_migrations_applied WHERE filename = '20261245_dovec_sync_pause.sql')
                              > now() - interval '3 hours 30 minutes', false)
              THEN 'OK'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-sync' AND NOT active) = 1
              THEN 'STALE dovec-sync-resume (did not fire) ← apply 20261246'
            ELSE 'LEFTOVER dovec-sync-resume ← apply 20261246' END

UNION ALL
-- ─── 20261232: dovec-lead-retry every 10 minutes at :05, POSTs {"mode":"retry"} only when a retry or old pending lead exists ───
SELECT '20261232_dovec_cron', 'dovec-lead-retry: schedule 5,15,25,35,45,55 * * * *, function URL, Vault key, retry body, EXISTS gate, no inline key',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-lead-retry') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-lead-retry' AND active
                    AND schedule = '5,15,25,35,45,55 * * * *'
                    AND command LIKE '%/functions/v1/dovec-lead%'
                    AND command LIKE '%name = ''novest_sync_key''%'
                    AND command LIKE '%"mode":"retry"%'
                    AND command LIKE '%WHERE EXISTS (SELECT 1 FROM public.dovec_leads l%'
                    AND command LIKE '%WHERE NOT l.is_test%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261232: dovec-leads-wipe runs daily at 03:30 and calls the PII wipe function ───
SELECT '20261232_dovec_cron', 'dovec-leads-wipe: schedule 30 3 * * * and the exact wipe call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-leads-wipe') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-leads-wipe' AND active
                    AND schedule = '30 3 * * *'
                    AND btrim(command) = 'SELECT public.dovec_leads_wipe_pii();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261241: dovec-health-check every 15 minutes at :09 :24 :39 :54, the exact watchdog call ───
SELECT '20261241_dovec_health_watchdog', 'dovec-health-check: schedule 9,24,39,54 * * * * and the exact watchdog call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-health-check') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-health-check' AND active
                    AND schedule = '9,24,39,54 * * * *'
                    AND btrim(command) = 'SELECT public.dovec_health_watchdog();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261242: dovec-notify-undelivered runs every 10 minutes at :07 and calls the notifier (no edge function) ───
SELECT '20261242_dovec_undelivered_notice', 'dovec-notify-undelivered: schedule 7,17,27,37,47,57 * * * * and the exact call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-notify-undelivered') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'dovec-notify-undelivered' AND active
                    AND schedule = '7,17,27,37,47,57 * * * *'
                    AND btrim(command) = 'SELECT public.dovec_notify_undelivered();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261185: marketplace-maintenance runs daily at 01:23 UTC and POSTs {"apply": true} with the Vault key ───
SELECT '20261185_marketplace_maintenance', 'marketplace-maintenance: schedule 23 1 * * *, Vault key, apply body',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'marketplace-maintenance') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'marketplace-maintenance' AND active
                    AND schedule = '23 1 * * *'
                    AND command LIKE '%/functions/v1/marketplace-maintenance%'
                    AND command LIKE '%name = ''novest_sync_key''%'
                    AND command LIKE '%{"apply": true}%') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261196: marketplace-photo-review-reminder runs every 5 minutes and calls the reminder function (no edge function) ───
SELECT '20261196_marketplace_photo_review_reminder', 'marketplace-photo-review-reminder: schedule */5 * * * * and the exact call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'marketplace-photo-review-reminder') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'marketplace-photo-review-reminder' AND active
                    AND schedule = '*/5 * * * *'
                    AND btrim(command) = 'SELECT public.marketplace_photo_review_reminder();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END

UNION ALL
-- ─── 20261205: EVERY cron job has exactly one data_jobs row, and every listed name exists ───
-- DERIVED from cron.job and data_jobs, never from a list: a new cron job nobody registered turns this red and names itself.
-- (The 27 pre-existing jobs + purge-data-job-runs are covered at apply; this keeps it true.) The tables are reached through
-- query_to_xml so a missing data_jobs reads MISSING instead of killing QUERY 2.
-- 1205-Q2-BEGIN
SELECT '20261205_data_jobs',
       CASE WHEN to_regclass('public.data_jobs') IS NULL THEN 'every cron job has a data_jobs row'
            ELSE coalesce('uncovered: ' || (xpath('/row/n/text()', query_to_xml(
                   'SELECT string_agg(j.jobname, '', '' ORDER BY j.jobname) AS n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1',
                   false, true, '')))[1]::text,
                 'listed but absent: ' || (xpath('/row/n/text()', query_to_xml(
                   'SELECT string_agg(DISTINCT n, '', '' ORDER BY n) AS n FROM public.data_jobs d, unnest(d.cron_jobnames) AS n WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = n)',
                   false, true, '')))[1]::text,
                 'every cron job has a data_jobs row') END,
       CASE WHEN to_regclass('public.data_jobs') IS NULL THEN 'MISSING'
            WHEN (xpath('/row/n/text()', query_to_xml(
                   'SELECT count(*) AS n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1',
                   false, true, '')))[1]::text IS DISTINCT FROM '0'
              OR (xpath('/row/n/text()', query_to_xml(
                   'SELECT count(*) AS n FROM public.data_jobs d, unnest(d.cron_jobnames) AS n WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname = n)',
                   false, true, '')))[1]::text IS DISTINCT FROM '0'
              THEN 'UNREGISTERED CRON JOB ← FIX'
            ELSE 'OK' END
UNION ALL
SELECT '20261205_data_jobs', 'purge-data-job-runs: schedule 43 3 * * * and the exact 90-day delete',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-data-job-runs') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-data-job-runs' AND active
                    AND schedule = '43 3 * * *'
                    AND btrim(command) = 'DELETE FROM public.data_job_runs WHERE started_at < now() - interval ''90 days''') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END
UNION ALL
SELECT '20261211_data_jobs_watchdog', 'data-jobs-watchdog: schedule 14,44 * * * * and the exact call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'data-jobs-watchdog') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'data-jobs-watchdog' AND active
                    AND schedule = '14,44 * * * *'
                    AND btrim(command) = 'SELECT public.data_jobs_watchdog();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END
UNION ALL
SELECT '20261257_rental_monthly', 'rental-monthly-close: schedule 20 0 * * * and the exact call',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rental-monthly-close') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'rental-monthly-close' AND active
                    AND schedule = '20 0 * * *'
                    AND btrim(command) = 'SELECT public.rental_close_months();') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END
UNION ALL
SELECT '20261270_admin_users_audit_lock', 'purge-admin-audit: schedule 47 3 * * * and the exact 12-month delete',
       CASE WHEN NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-admin-audit') THEN 'MISSING'
            WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-admin-audit' AND active
                    AND schedule = '47 3 * * *'
                    AND btrim(command) = 'DELETE FROM private.admin_audit WHERE at < now() - interval ''12 months''') = 1
              THEN 'OK'
            ELSE 'WRONG SCHEDULE OR COMMAND ← FIX' END
-- 1205-Q2-END

UNION ALL
-- ─── 1139: duty-push and google-places-refresh wait 60 s for pg_net's reply (the 5 s default logged a timeout 2026-10-26 15:00Z) ───
-- The duty-push SCHEDULE is no longer this token's fact: 20261221 moved it to 27,57 and its own token below owns it (one count, one owner).
SELECT '20261139_duty_push_places_refresh_cron_timeout', 'duty-push + google-places-refresh: Vault key, 60 s timeout, original gate/body kept (duty-push schedule: see 20261221)',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE active
                    AND ((jobname = 'duty-push' AND command LIKE '%public.duty_push_due()%')
                      OR (jobname = 'google-places-refresh' AND schedule = '21 3 * * *' AND command LIKE '%"action":"refresh"%'))
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 2
              THEN 'OK'
            ELSE 'MISSING 60 s TIMEOUT OR WRONG SCHEDULE/COMMAND ← FIX' END

UNION ALL
-- ─── 20261221: duty-push fires 3 minutes early (27,57); the command is the 20261139 one, untouched ───
-- Owns the duty-push SCHEDULE (the 1139 token above keeps only the command halves). Red until the file is applied.
SELECT '20261221_duty_push_shift_3min', 'duty-push: exactly one job, active, schedule 27,57 * * * *, gate + 60 s timeout + Vault lookup, no inline key',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'duty-push') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'duty-push' AND active
                    AND schedule = '27,57 * * * *'
                    AND command LIKE '%public.duty_push_due()%'
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'duty-push IS NOT THE ACTIVE JOB AT 27,57 * * * * WITH ITS ORIGINAL COMMAND ← FIX (20261221)' END

UNION ALL
-- ─── 20261238: weekend-digest ticks at :03 / :33 on UTC Fridays and Saturdays and waits 60 s for pg_net's reply ───
-- Owns the weekend-digest SCHEDULE and its command (no earlier Q2 token named this job: one count, one owner). Red until the file is applied.
SELECT '20261238_weekend_digest_shift_3min', 'weekend-digest: exactly one job, active, schedule 3,33 * * * 5,6, gate + Vault lookup + timeout_milliseconds := 60000, no inline key',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'weekend-digest') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'weekend-digest' AND active
                    AND schedule = '3,33 * * * 5,6'
                    AND command LIKE '%WHERE public.weekend_digest_due()%'
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'weekend-digest IS NOT THE ACTIVE JOB AT 3,33 * * * 5,6 WITH THE GATE, THE VAULT LOOKUP AND THE 60 s TIMEOUT ← FIX (20261238)' END
UNION ALL
-- ─── 20261251: duty-push-receipts at 13,43 * * * *: 24 h null-out of ticket ids, then the gate; Vault lookup, 60 s timeout, no inline key ───
-- Owns this job's schedule and command (no earlier Q2 token names it). Red until the file is applied.
SELECT '20261251_duty_push_receipts', 'duty-push-receipts: exactly one job, active, schedule 13,43 * * * *, 24 h null-out + gate + Vault lookup + timeout_milliseconds := 60000, no inline key',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'duty-push-receipts') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'duty-push-receipts' AND active
                    AND schedule = '13,43 * * * *'
                    AND command LIKE '%SET ticket_ids = NULL%' AND command LIKE '%interval ''24 hours''%'
                    AND command LIKE '%WHERE public.duty_push_receipts_due()%'
                    AND command LIKE '%/functions/v1/duty-push-receipts%'
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'duty-push-receipts IS NOT THE ACTIVE JOB AT 13,43 * * * * WITH THE NULL-OUT, THE GATE, THE VAULT LOOKUP AND THE 60 s TIMEOUT ← FIX (20261251)' END
UNION ALL
-- ─── 20261262: event-reminders (15-minute tick, Vault key, 60 s timeout) and purge-event-going (daily 30-day purge) ───
-- Own these two jobs' schedule and command. Red until the file is applied.
SELECT '20261262_event_reminders_cron', 'event-reminders: exactly one job, active, schedule 1,16,31,46 * * * *, send-event-reminders URL + Vault lookup + timeout_milliseconds := 60000, no inline key',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'event-reminders') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'event-reminders' AND active
                    AND schedule = '1,16,31,46 * * * *'
                    AND command LIKE '%/functions/v1/send-event-reminders%'
                    AND command LIKE '%timeout_milliseconds := 60000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'event-reminders IS NOT THE ACTIVE JOB AT 1,16,31,46 * * * * WITH THE FUNCTION URL, THE VAULT LOOKUP AND THE 60 s TIMEOUT ← FIX (20261262)' END
UNION ALL
SELECT '20261262_event_reminders_cron', 'purge-event-going: exactly one job, active, schedule 49 3 * * *, deletes event_going + event_reminder_sends by event_listed_until older than 30 days, and event_reminder_runs older than 90 days',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-event-going') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'purge-event-going' AND active
                    AND schedule = '49 3 * * *'
                    AND command LIKE '%DELETE FROM public.event_going g%'
                    AND command LIKE '%DELETE FROM public.event_reminder_sends s%'
                    AND command LIKE '%public.event_listed_until(e) < now() - interval ''30 days''%'
                    AND command LIKE '%DELETE FROM public.event_reminder_runs WHERE started_at < now() - interval ''90 days''%') = 1
              THEN 'OK'
            ELSE 'purge-event-going IS NOT THE ACTIVE JOB AT 49 3 * * * WITH THE 30-DAY AND 90-DAY PURGES ← FIX (20261262)' END
UNION ALL
-- ─── 20261275: ktff-follow-push (4 min after the sync, gated) and purge-ktff-follows (daily 30-day purge) ───
SELECT '20261275_ktff_follow', 'ktff-follow-push: exactly one job, active, schedule 11,26,41,56 * * * *, ktff-follow-push URL + Vault lookup + timeout_milliseconds := 120000, gated by public.ktff_follow_due(), no inline key',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'ktff-follow-push') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'ktff-follow-push' AND active
                    AND schedule = '11,26,41,56 * * * *'
                    AND command LIKE '%/functions/v1/ktff-follow-push%'
                    AND command LIKE '%timeout_milliseconds := 120000%'
                    AND command LIKE '%vault.decrypted_secrets%'
                    AND command LIKE '%WHERE public.ktff_follow_due()%'
                    AND command NOT LIKE '%eyJ%' AND command NOT LIKE '%sb_secret%') = 1
              THEN 'OK'
            ELSE 'ktff-follow-push IS NOT THE ACTIVE GATED JOB AT 11,26,41,56 * * * * WITH THE FUNCTION URL, THE VAULT LOOKUP AND THE 120 s TIMEOUT ← FIX (20261275)' END
UNION ALL
SELECT '20261275_ktff_follow', 'purge-ktff-follows: exactly one job, active, schedule 19 3 * * *, deletes ktff_match_follows by kick-off 30 days, ktff_follow_sends older than 30 days and ktff_follow_runs older than 90 days',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-ktff-follows') = 1
             AND (SELECT count(*) FROM cron.job WHERE jobname = 'purge-ktff-follows' AND active
                    AND schedule = '19 3 * * *'
                    AND command LIKE '%DELETE FROM public.ktff_match_follows m%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval ''30 days''%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval ''90 days''%') = 1
              THEN 'OK'
            ELSE 'purge-ktff-follows IS NOT THE ACTIVE JOB AT 19 3 * * * WITH THE FOLLOW, LEDGER AND RUN PURGES ← FIX (20261275)' END
UNION ALL
SELECT '20261283_ktff_follow_no_token', 'purge-ktff-follows also deletes ktff_follow_no_token markers older than 30 days (and still carries the 30-day ledger delete)',
       CASE WHEN (SELECT count(*) FROM cron.job WHERE jobname = 'purge-ktff-follows' AND active
                    AND schedule = '19 3 * * *'
                    AND command LIKE '%DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval ''30 days''%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_no_token WHERE noted_at < now() - interval ''30 days''%') = 1
              THEN 'OK'
            ELSE 'purge-ktff-follows DOES NOT DELETE ktff_follow_no_token MARKERS OLDER THAN 30 DAYS ← FIX (20261283)' END
ORDER BY status ASC, migration;


-- ═══════════════════════════════════════════════════════════════════════════
-- ═══ QUERY 3 / 5 — RLS POLICY COUNT per table — run alone ═══
-- ═══════════════════════════════════════════════════════════════════════════
-- Sanity vs capture_5's 172 policies. A table that should be locked down but
-- shows 0 = a gap.
SELECT tablename, count(*) AS policies
FROM pg_policies WHERE schemaname='public'
GROUP BY tablename ORDER BY tablename;


-- ═══════════════════════════════════════════════════════════════════════════
-- ═══ QUERY 4 / 5 — STORAGE.OBJECTS POLICIES — run alone (down to the QUERY 5 banner) ═══
-- ═══════════════════════════════════════════════════════════════════════════
-- Bucket ACLs live OUTSIDE migrations/ (dashboard / Slices 1-2), so nothing else
-- catches drift on them. Listing, not pass/fail — eyeball each policy's
-- cmd / roles / qual / with_check. Reference after Slices 1-2:
--                • provider-documents / provider-credentials: *_owner_{insert,select,
--                  update,delete} (writes carry NOT is_anonymous_session()) + the
--                  pre-existing *_admin_read SELECT. No public/anon rows.
--                • estate-agent-documents INSERT pins the uploader UID by folder segment [1].
--                  (event-images: since 20261264 INSERT and DELETE are admin-only, event_images_admin_insert /
--                  event_images_admin_delete; place-submissions (private) has place_submissions_insert / _select /
--                  _delete / _admin_move; photo-quarantine has no policy; 20261265 replaces place_photos_upload with
--                  place_photos_admin_insert.)
--                • public image buckets — SEE THE NEXT PARAGRAPH, THIS IS NOW PARTLY CLOSED.
--                  facility-images / property-images / event-images keep their broad
--                  `USING (bucket_id=…)` SELECT and remain enumerable; their content is
--                  business and place photos, not people.
--                ✅ CLOSED 2026-09-20 FOR avatars, by 20261040 — the one bucket whose
--                  path was IDENTITY-DERIVED (`{user_id}/avatar.{ext}`), so enumerating
--                  it returned a face WITH its owner's uuid, on a declared 13-17 app.
--                  Fixed by making the bucket PRIVATE (public = false) plus four
--                  owner-scoped policies and signed URLs on the client — NOT by
--                  tightening a SELECT policy, for the reason stated immediately below.
--                  Also closed 2026-09-20: property-images writes, by 20261039 — they
--                  pinned no uid and admitted GUESTS.
--                ── OPEN, KNOWN, AND DELIBERATELY UNFIXED (captured 2026-09-21) ──
--                  20261042 made all 36 policies drift-checkable by capturing the nine
--                  that existed only in the dashboard. It captured them VERBATIM,
--                  defects included, so that each fix below lands as a visible diff
--                  against a known baseline rather than as an untraceable improvement.
--                  All of these belong to the PLACE-PHOTOS SLICE:
--                    • "Providers manage own facility images" — FOR ALL TO **public**,
--                      gated only on facility ownership. The widest grant in the set:
--                      every command, to `public` rather than `authenticated`.
--                    • "organizer delete own event images"    — uid-pinned at segment
--                      [2], NO is_anonymous_session() guard. A guest carries a real
--                      auth.uid(), so the pin admits guests.
--                    • property_images_delete                 — uid-pinned at segment
--                      [1], NO guest guard, AND granted TO **public**. Both at once.
--                    • place_photos_upload (20260823)         — guest-guarded but NOT
--                      uid-pinned: the mirror-image defect.
--                    • ad-images / event-images / place-photos / property-images /
--                      towing-logos carry NO file_size_limit and NO allowed_mime_types.
--                  Two captured policies also reference UNQUALIFIED `facilities` and
--                  `is_admin()`, so they bind against search_path at CREATE time.
--                  Qualifying them is part of the same slice.
--                  ⚠ AND NOTE (measured 2026-08-23 against towing-logos): for a bucket
--                  with public = true, Storage serves reads WITHOUT evaluating RLS at
--                  all — a request with no apikey and no Authorization header still
--                  returns 200 and the bytes. So those broad SELECT policies are not
--                  what grants anon read, and TIGHTENING THEM WOULD NOT CLOSE THE
--                  ENUMERATION FOLLOW-UP. Only flipping a bucket to private makes its
--                  SELECT policy load-bearing. Do not mistake a green public-URL fetch
--                  for evidence that a bucket's read policy works.
--                • place-photos (0823): place_photos_public (SELECT, bucket-scoped) +
--                  place_photos_upload (INSERT authenticated, bucket-scoped, anon-guarded) +
--                  place_photos_delete (DELETE, foldername[1]=uid OR is_admin(), anon-guarded).
--                  Expect exactly these 3 (no UPDATE — uploads are upsert:false).
--                • towing-logos (0905): towing_logos_public_read (SELECT, bucket-scoped)
--                  + towing_logos_admin_{insert,update,delete} (authenticated, is_admin(),
--                  anon-guarded). Expect exactly these 4. This bucket is created BY the
--                  migration, not by hand — the provider-documents/estate-agent-documents
--                  lesson was that a dashboard-made bucket with un-applied policies looks
--                  identical to a working one until somebody tries to upload. ─────
SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname='storage' AND tablename='objects'
ORDER BY policyname;


-- ═══ QUERY 5 / 5 — STORE-UPDATE BLOCKING GATE — run alone (to end of file) ═══
--
-- ⚠ THIS IS A POLICY GATE, NOT A DRIFT CHECK, AND IT IS DELIBERATELY NOT IN QUERY 1.
--
-- It reads ROW DATA from app_versions, which only exists once 20261051 is applied. A bare
-- reference to a missing relation is resolved at PARSE time, so putting it in QUERY 1 would
-- make the whole main report die with 42P01 on any database that has not applied 20261051 —
-- and the likeliest run order is exactly "run verify_schema, see what is missing, then apply
-- it". Same trap the 0923 notify_owner_text token documents. Out here it can only fail
-- itself.
--
-- WHAT IT GUARDS: min_supported_version BLOCKS the app. '1.0.0' blocks nobody — 1.0.0
-- binaries carry no expo-updates and can never receive the OTA, so no reachable install sits
-- below it. Raising it on either row switches blocking ON for real users.
--
-- Before that happens, an iOS build containing the popup must pass the force-tier checks on
-- a device, on BOTH platforms. Android: the modal blocks, both escapes open and return, and
-- hardware back cannot escape. iOS adds the native Modal against the emergency ROOT OVERLAY,
-- the absence of hardware back, and the itms-apps:// link. See "Store-update popup" in
-- CLAUDE.md; the 2026-09-25 release shipped soft-only and exercised neither force path.
--
-- A 'BLOCKING ON' verdict is not automatically wrong — it is a question. Answer it by
-- doing the device pass on BOTH Android and iOS, and saying so in the commit that raises
-- the value. The 2026-09-25 pass was soft-tier only; nothing about blocking was exercised.
SELECT
  CASE
    WHEN count(*) FILTER (WHERE platform IN ('ios','android')) <> 2
      THEN 'INCOMPLETE — expected one ios and one android row; found ' || count(*)::text
    WHEN bool_and(min_supported_version = '1.0.0')
      THEN 'OK — blocking OFF on both platforms (min_supported_version = 1.0.0)'
    ELSE 'BLOCKING ON ← force-tier device pass required on BOTH Android and iOS (CLAUDE.md: Store-update popup)'
  END AS verdict,
  string_agg(platform || ': latest=' || latest_version || ' min=' || min_supported_version,
             ' · ' ORDER BY platform) AS rows_read
FROM public.app_versions;
