-- Keep word and scheduling data in the same transaction for every entry point.
create or replace function public.create_vocabulary_word(p_workspace_id uuid, p_word jsonb)
returns table(id uuid, created_at timestamptz)
language plpgsql security invoker set search_path = ''
as $$
declare
    owner_id uuid := auth.uid();
    folder uuid := (p_word->>'folder_id')::uuid;
begin
    if folder is not null and not exists (
        select 1 from public.folders f where f.id = folder
        and f.workspace_id = p_workspace_id and f.user_id = owner_id
    ) then
        raise exception 'Folder not found in this workspace';
    end if;

    insert into public.words as w (
        user_id, workspace_id, folder_id, word, meaning, example_sentence,
        source_language, target_language, cefr_level, notes
    ) values (
        owner_id, p_workspace_id, folder, p_word->>'word', p_word->>'meaning',
        p_word->>'example_sentence', p_word->>'source_language', p_word->>'target_language',
        p_word->>'cefr_level', p_word->>'notes'
    ) returning w.id, w.created_at into id, created_at;

    -- Use the same initial scheduling defaults as the original schema.
    insert into public.word_progress (user_id, workspace_id, word_id)
    values (owner_id, p_workspace_id, id);
    return next;
end;
$$;

-- Match the source snapshot as well as the owner. Never overwrite grammar or a newer edit.
create or replace function public.save_word_types(p_workspace_id uuid, p_entries jsonb)
returns table(id uuid)
language sql security invoker set search_path = ''
as $$
    update public.words w
    set forms = jsonb_build_object('partOfSpeech', e.label, 'typeOnly', true)
    from jsonb_to_recordset(p_entries) as e(id uuid, word text, meaning text, source_language text, label text)
    where w.id = e.id and w.workspace_id = p_workspace_id and w.user_id = (select auth.uid())
      and w.forms is null and w.word = e.word and w.meaning = e.meaning
      and w.source_language = e.source_language
      and e.label in ('noun','verb','adjective','adverb','phrase','idiom','pronoun','preposition',
                      'conjunction','interjection','determiner','other')
    returning w.id;
$$;

revoke execute on function public.create_vocabulary_word(uuid, jsonb) from public, anon;
revoke execute on function public.save_word_types(uuid, jsonb) from public, anon;
grant execute on function public.create_vocabulary_word(uuid, jsonb) to authenticated;
grant execute on function public.save_word_types(uuid, jsonb) to authenticated;

-- Skip users already notified today before consulting logs. Stop counting at the goal.
create or replace function public.claim_due_daily_reminders()
returns table (user_id uuid, time_zone text, daily_goal smallint, local_date date)
language sql
security definer
set search_path = public, pg_temp
as $$
    with clock as materialized (
        select statement_timestamp() as checked_at
    ), candidates as (
        select
            settings.user_id,
            settings.time_zone,
            settings.daily_goal,
            settings.reminder_time,
            (clock.checked_at at time zone settings.time_zone)::date as local_date,
            date_trunc('minute', clock.checked_at at time zone settings.time_zone)::time as local_time,
            ((clock.checked_at at time zone settings.time_zone)::date::timestamp at time zone settings.time_zone) as local_day_start,
            ((clock.checked_at at time zone settings.time_zone)::date + 1)::timestamp at time zone settings.time_zone as local_day_end
        from public.daily_reminder_settings as settings
        cross join clock
        where settings.enabled
          and settings.last_sent_on is distinct from (clock.checked_at at time zone settings.time_zone)::date
    ), eligible as materialized (
        select candidates.*
        from candidates
        where candidates.local_time >= date_trunc('minute', candidates.reminder_time)::time
          and exists (
              select 1
              from public.push_subscriptions as subscriptions
              where subscriptions.user_id = candidates.user_id
          )
    ), due as (
        select eligible.*
        from eligible
        where not exists (
            select 1 from public.review_logs as logs
            where logs.user_id = eligible.user_id
              and logs.reviewed_at >= eligible.local_day_start
              and logs.reviewed_at < eligible.local_day_end
            offset (eligible.daily_goal - 1) limit 1
        )
    ), claimed as (
        update public.daily_reminder_settings as settings
        set last_sent_on = due.local_date,
            updated_at = statement_timestamp()
        from due
        where settings.user_id = due.user_id
          and settings.last_sent_on is distinct from due.local_date
        returning settings.user_id, settings.time_zone, settings.daily_goal, settings.last_sent_on as local_date
    )
    select claimed.user_id, claimed.time_zone, claimed.daily_goal, claimed.local_date
    from claimed;
$$;

revoke all on function public.claim_due_daily_reminders() from public, anon, authenticated;
grant execute on function public.claim_due_daily_reminders() to service_role;
