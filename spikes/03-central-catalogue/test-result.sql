\o
select n, case when ok then 'ok' else 'FAIL' end as result, name from t.result order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.result;
do $$ begin if exists (select from t.result where not ok) then raise exception 'a test failed'; end if; end $$;
