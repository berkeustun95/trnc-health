-- WhatsApp orders: why did the first test send (27 Dec, ~12:34 UTC, ADA Test Mutfak) fail? (read-only)
-- Reads the send rows created today: state, template, Meta's error code (classified), attempts and step times.
-- No ids, no wamids, no user ids, no phone numbers, no counts of users.
select json_build_object(
  'sends_today', (
    select coalesce(json_agg(json_build_object(
      'state', s.state, 'template', s.template_name, 'error_code', s.error_code, 'attempts', s.attempts,
      'created', to_char(s.created_at at time zone 'UTC', 'HH24:MI:SS'),
      'accepted', to_char(s.accepted_at at time zone 'UTC', 'HH24:MI:SS'),
      'sent', to_char(s.sent_at at time zone 'UTC', 'HH24:MI:SS'),
      'delivered', to_char(s.delivered_at at time zone 'UTC', 'HH24:MI:SS'),
      'failed', to_char(s.failed_at at time zone 'UTC', 'HH24:MI:SS'),
      'order_auto_result', o.auto_result, 'order_status', o.status
    ) order by s.created_at), '[]'::json)
    from public.eatery_order_sends s join public.eatery_orders o on o.id = s.order_id
    where s.created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
  )
) as wa_first_send;
