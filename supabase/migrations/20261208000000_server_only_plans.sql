-- Apply ONLY AFTER the matching website code is live; the old page writes columns this blocks.
-- Plans and usage records become writable by the server (service role) only.
begin;

revoke insert, update, delete, truncate on public.profiles from anon, authenticated;
grant update (full_name, bar_council_no, initials, high_court, specialisation, city,
              office_address, firm_name, phone, title, years_experience, updated_at)
  on public.profiles to authenticated;

revoke insert, update, delete, truncate on public.generation_logs from anon, authenticated;

commit;

-- Rollback:
-- grant insert, update, delete on public.profiles, public.generation_logs to authenticated;
