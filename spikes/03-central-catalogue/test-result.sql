\o
select n, case when ok then 'ok' else 'FAIL' end as result, name from t.result order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.result;
