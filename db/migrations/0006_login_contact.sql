-- הקוד יכול להישלח במייל או במסרון, ולכן האתר צריך את שני היעדים של כניסה שמחכה לקוד.
-- אין כאן שינוי בנתונים: סיסמאות, טלפונים וכניסות קיימות נשארים.

create function app.login_contact(p_token_hash text) returns table (email text, phone text)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select u.email, u.phone from public.login_codes c join public.users u on u.id = c.user_id
  where c.token_hash = p_token_hash and c.expires_at > now() and u.status = 'active'
$$;
alter function app.login_contact(text) owner to aido_system;
grant execute on function app.login_contact(text) to aido_app;

drop function app.login_phone(text);
