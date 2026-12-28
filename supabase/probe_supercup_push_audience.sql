-- Süper Kupa good-luck push (2026-12-25): who the admin Broadcast tab's "Customers" target reaches. Read-only, counts only.
-- Same rule as admin-push: role = 'customer', one push per distinct profiles.push_token (onePerToken). The match-only token
-- (ktff_follow_settings.push_token) is never used by a broadcast. Inbox-only = customer profiles with no push_token: the
-- broadcast writes them an in-app notification too. Partner-linked = a token whose customer profile runs a Keşfet place.
with c as (
  select p.id, p.push_token from public.profiles p where p.role = 'customer'
), t as (
  select push_token, bool_or(exists (select 1 from public.place_members m where m.user_id = c.id)) as partner_linked,
         bool_or(exists (select 1 from public.live_score_editors e where e.user_id = c.id)) as score_editor
    from c where push_token is not null group by push_token
)
select json_build_object(
  'phones_customers_target', (select count(*) from t),
  'phones_partner_linked',   (select count(*) from t where partner_linked),
  'phones_score_editor',     (select count(*) from t where score_editor),
  'phones_all_target',       (select count(distinct push_token) from public.profiles where push_token is not null),
  'inbox_only_customers',    (select count(*) from c where push_token is null)
) as supercup_push_audience;
