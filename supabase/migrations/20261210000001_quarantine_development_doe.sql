-- Reversible quarantine of the original, exactly identifiable development DOE seed.
-- Match date + exact development note + absent PDF URL + empty area + seed formula.
-- Different prices, official source URLs and legitimate DOE rows are preserved.
begin;
create table if not exists gasta_private.development_doe_archive (
  source_table text not null,
  row_id uuid not null,
  row_data jsonb not null,
  quarantined_at timestamptz not null default now(),
  primary key(source_table,row_id)
);
revoke all on gasta_private.development_doe_archive from public,anon,authenticated;
create temporary table gasta_development_doe_candidates on commit drop as
select fp.id, fp.bulletin_id from public.fuel_prices fp
join public.fuel_price_bulletins b on b.id=fp.bulletin_id
join public.regions r on r.id=fp.region_id
join public.oil_companies c on c.id=fp.oil_company_id
join public.fuel_types ft on ft.id=fp.fuel_type_id
where ((b.bulletin_date='2026-08-05' and b.notes='Dev sample — current week')
 or (b.bulletin_date='2026-07-29' and b.notes='Dev sample — prior week for trend'))
and b.source_pdf_url is null and coalesce(fp.area_name,'')=''
and fp.price_per_liter =
(case ft.code when 'RON_91' then 58.50 when 'RON_95' then 62.20 when 'RON_97' then 66.80
 when 'RON_100' then 72.50 when 'DIESEL' then 54.30 when 'DIESEL_PLUS' then 56.10 when 'KEROSENE' then 48.90 end)
+ (case r.code when 'NCR' then 0 when 'NORTH_LUZON' then -0.40 when 'SOUTH_LUZON' then -0.20 when 'VISAYAS' then 0.60 when 'MINDANAO' then 0.80 end)
+ (case c.slug when 'petron' then 0 when 'shell' then 0.15 when 'caltex' then 0.10 when 'total' then -0.05 when 'seaoil' then -0.20 when 'unioil' then -0.15 when 'phoenix' then -0.25 when 'jetti' then -0.30 end)
- (case when b.bulletin_date='2026-07-29' then 0.80 else 0 end);
insert into gasta_private.development_doe_archive(source_table,row_id,row_data)
select 'fuel_prices',fp.id,to_jsonb(fp) from public.fuel_prices fp
join gasta_development_doe_candidates c on c.id=fp.id
on conflict(source_table,row_id) do nothing;
delete from public.fuel_prices fp using gasta_development_doe_candidates c where fp.id=c.id;
-- A bulletin is removed only when all its rows matched and were quarantined.
insert into gasta_private.development_doe_archive(source_table,row_id,row_data)
select 'fuel_price_bulletins',b.id,to_jsonb(b) from public.fuel_price_bulletins b
where b.id in(select bulletin_id from gasta_development_doe_candidates)
and not exists(select 1 from public.fuel_prices fp where fp.bulletin_id=b.id)
on conflict(source_table,row_id) do nothing;
delete from public.fuel_price_bulletins b
where b.id in(select bulletin_id from gasta_development_doe_candidates)
and not exists(select 1 from public.fuel_prices fp where fp.bulletin_id=b.id);
commit;
