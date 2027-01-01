-- Keep historical rows intact. The client loads individual reviews at or after p_before.
create or replace function public.review_history_summary(
    p_workspace_id uuid, p_before timestamptz, p_timezone text
) returns jsonb
language sql stable security invoker
set search_path = ''
as $$
    with summary as (
        select word_id, (reviewed_at at time zone p_timezone)::date as local_day,
               count(*) as total, count(*) filter (where rating = 'forgot') as forgotten,
               max(reviewed_at) filter (where rating = 'forgot') as last_forgotten
        from public.review_logs
        where user_id = (select auth.uid()) and workspace_id = p_workspace_id
          and reviewed_at < p_before
        group by grouping sets ((word_id), ((reviewed_at at time zone p_timezone)::date))
    )
    select jsonb_build_object(
        'days', coalesce(jsonb_agg(to_char(local_day, 'YYYY-MM-DD')) filter (where local_day is not null), '[]'),
        'words', coalesce(jsonb_agg(jsonb_build_object(
            'wordId', word_id, 'total', total, 'forgotten', forgotten
        ) order by last_forgotten desc nulls last) filter (where word_id is not null), '[]')
    ) from summary;
$$;

revoke execute on function public.review_history_summary(uuid, timestamptz, text) from public, anon;
grant execute on function public.review_history_summary(uuid, timestamptz, text) to authenticated;

create index if not exists review_logs_word_history_idx
    on public.review_logs (word_id, reviewed_at desc, id);
