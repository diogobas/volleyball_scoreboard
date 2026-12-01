begin;

create table private.group_seasons (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  starts_on date not null check (starts_on between date '0001-01-01' and date '9999-12-31'),
  unique (group_id, starts_on)
);

alter table private.group_seasons enable row level security;
revoke all on private.group_seasons from public, anon, authenticated;

create view private.published_match_dates as
select m.*,
  coalesce(m.played_on, (coalesce(m.started_at, m.closed_at) at time zone g.time_zone)::date) as played_date,
  coalesce(m.started_at, m.closed_at) as played_at
from public.matches m join public.groups g on g.id = m.group_id
where m.published;

create function private.legacy_season_period(p_date date) returns text
language sql immutable strict set search_path = '' as $$
  select case extract(month from p_date)::int
    when 12 then 'winter' when 1 then 'winter' when 2 then 'winter'
    when 3 then 'spring' when 4 then 'spring' when 5 then 'spring'
    when 6 then 'summer' when 7 then 'summer' when 8 then 'summer'
    else 'fall'
  end;
$$;

create view private.published_match_seasons as
select m.*, coalesce(s.id::text,
  'legacy:' || extract(year from m.played_date)::int || ':' || private.legacy_season_period(m.played_date)
) as season_id
from private.published_match_dates m
left join lateral (
  select id from private.group_seasons
  where group_id = m.group_id and starts_on <= m.played_date
  order by starts_on desc limit 1
) s on true;

create function private.group_season_impact(p_group_id uuid, p_starts_on date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  g public.groups;
  retroactive boolean;
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  select * into strict g from public.groups where id = p_group_id;
  if p_starts_on is null or p_starts_on not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Choose a valid start date.' using errcode = '22023';
  end if;
  if exists (select 1 from private.group_seasons where group_id = g.id and starts_on >= p_starts_on) then
    raise exception 'The start date must be after the last season start.' using errcode = '22023';
  end if;
  retroactive := p_starts_on < (current_timestamp at time zone g.time_zone)::date;
  return jsonb_build_object(
    'retroactive', retroactive,
    'match_count', (select count(*) from private.published_match_dates where group_id = g.id and played_date >= p_starts_on)
  );
end;
$$;

create function public.preview_group_season(p_group_id uuid, p_starts_on date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.group_season_impact(p_group_id, p_starts_on);
$$;

create function public.start_group_season(
  p_group_id uuid, p_name text, p_starts_on date, p_expected_match_count integer default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  season private.group_seasons;
  impact jsonb;
  clean_name text := btrim(p_name);
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  perform 1 from public.groups where id = p_group_id for update;
  impact := private.group_season_impact(p_group_id, p_starts_on);
  if clean_name is null or char_length(clean_name) not between 1 and 100 then
    raise exception 'Enter a season name with 1–100 characters.' using errcode = '22023';
  end if;
  if ((impact->>'retroactive')::boolean or p_expected_match_count is not null)
    and p_expected_match_count is distinct from (impact->>'match_count')::integer then
    raise exception 'Published matches changed or the season needs confirmation. Review the preview again.' using errcode = '40001';
  end if;
  insert into private.group_seasons(group_id, name, starts_on)
  values (p_group_id, clean_name, p_starts_on) returning * into season;
  return jsonb_build_object('id', season.id);
end;
$$;

revoke all on private.published_match_dates, private.published_match_seasons from public, anon, authenticated;
revoke all on function private.legacy_season_period(date), private.group_season_impact(uuid, date)
  from public, anon, authenticated;
revoke all on function public.preview_group_season(uuid, date), public.start_group_season(uuid, text, date, integer)
  from public, anon, authenticated;
grant execute on function public.preview_group_season(uuid, date), public.start_group_season(uuid, text, date, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
