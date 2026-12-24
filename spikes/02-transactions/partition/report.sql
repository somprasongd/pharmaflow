begin; select set_config('pf.shop_id','7',true);
select sum(amount) from sale.:t where sold_at>='2023-03-01' and sold_at<'2023-04-01';
commit;
