\set s random(1,20)
begin; select set_config('pf.shop_id',:s::text,true);
insert into sale.:t values(:s, 10000000+nextval('public.q'), now(), 1, 1);
commit;
