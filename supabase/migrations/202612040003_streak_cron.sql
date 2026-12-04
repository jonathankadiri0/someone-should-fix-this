-- Schedules hourly invocation of the `streak-reminders` Supabase Edge Function
-- using pg_cron + pg_net. Requires pg_cron and pg_net extensions enabled in Supabase,
-- and Vault secrets `ssft_edge_function_url` (e.g. https://<project-ref>.supabase.co/functions/v1/streak-reminders)
-- and `ssft_cron_secret` (matching CRON_SECRET).

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid)
    from cron.job
    where jobname = 'ssft-streak-reminders-hourly';

    perform cron.schedule(
      'ssft-streak-reminders-hourly',
      '0 * * * *',
      $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'ssft_edge_function_url' limit 1),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'ssft_cron_secret' limit 1)
        ),
        body := '{}'::jsonb
      )
      where exists (select 1 from vault.decrypted_secrets where name = 'ssft_edge_function_url')
        and exists (select 1 from vault.decrypted_secrets where name = 'ssft_cron_secret');
      $job$
    );
  end if;
end
$$;
