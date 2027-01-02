-- Is every saved check-in question and place story switched off, and is each one what was imported? Read-only: content settings, no user rows, no text and no answers in the output.
-- Expect: questions_all_off true, stories_all_off true, questions_switch 'off'. Each fingerprint is compared on the Mac with the import file in the vault.
WITH q AS (
  SELECT q.place_id, q.kind, q.is_active, q.verified_at IS NOT NULL AS checked,
         md5((SELECT string_agg(e.key || '=' || e.value, '|' ORDER BY e.key COLLATE "C") FROM jsonb_each_text(q.question_i18n) e)
             || '#' || (SELECT string_agg(o.n || ':' || e.key || '=' || e.value, '|' ORDER BY o.n, e.key COLLATE "C")
                          FROM jsonb_array_elements(q.options_i18n) WITH ORDINALITY o(v, n), jsonb_each_text(o.v) e)
             || '#' || q.correct_index) AS print
    FROM public.checkin_questions q
), s AS (
  SELECT s.place_id, s.is_active, s.verified_at IS NOT NULL AS checked,
         md5((SELECT string_agg(e.key || '=' || e.value, '|' ORDER BY e.key COLLATE "C") FROM jsonb_each_text(s.story_i18n) e)) AS print
    FROM public.place_stories s
)
SELECT (SELECT bool_and(NOT is_active) FROM q) AS questions_all_off,
       (SELECT bool_and(NOT is_active) FROM s) AS stories_all_off,
       COALESCE((SELECT mode FROM public.checkin_part_settings WHERE part = 'questions'), '(no row)') AS questions_switch,
       (SELECT json_agg(q ORDER BY q.place_id, q.print) FROM q) AS questions,
       (SELECT json_agg(s ORDER BY s.place_id) FROM s) AS stories,
       now() AS read_at;
