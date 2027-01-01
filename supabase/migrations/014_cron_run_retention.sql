-- pg_cron is enabled by migration 007. Reapplying updates this named job.
select cron.schedule(
    'lexicon-loop-prune-cron-history',
    '15 3 * * *',
    $cleanup$
        delete from cron.job_run_details
        where end_time < now() - interval '168 hours';
    $cleanup$
);
