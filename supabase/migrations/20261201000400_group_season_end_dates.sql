begin;

alter table private.group_seasons add column ends_on date
  check (ends_on between starts_on and date '9999-12-31');

create or replace view private.published_match_seasons as
select m.*, coalesce(
  case when s.ends_on is null or m.played_date <= s.ends_on then s.id::text end,
  'legacy:' || extract(year from m.played_date)::int || ':' || private.legacy_season_period(m.played_date)
) as season_id
from private.published_match_dates m
left join lateral (
  select id, ends_on from private.group_seasons
  where group_id = m.group_id and starts_on <= m.played_date
  order by starts_on desc limit 1
) s on true;

create function private.validate_group_season_dates(
  p_group_id uuid, p_season_id uuid, p_starts_on date, p_ends_on date
) returns void
language plpgsql stable set search_path = '' as $$
begin
  if p_starts_on is null or p_starts_on not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Choose a valid start date.' using errcode = '22023';
  end if;
  if p_ends_on is not null and p_ends_on not between p_starts_on and date '9999-12-31' then
    raise exception 'The end date must be on or after the start date.' using errcode = '22023';
  end if;
  if exists (
    select 1 from private.group_seasons
    where group_id = p_group_id and id is distinct from p_season_id and starts_on = p_starts_on
  ) then
    raise exception 'Another season already starts on this date.' using errcode = '23505';
  end if;
  if exists (
    select 1 from private.group_seasons
    where group_id = p_group_id and id is distinct from p_season_id and (
      (starts_on < p_starts_on and ends_on >= p_starts_on) or
      (starts_on > p_starts_on and starts_on <= p_ends_on)
    )
  ) then
    raise exception 'These dates overlap another season in this group.' using errcode = '22023';
  end if;
end;
$$;

create function private.group_season_window_impact(p_group_id uuid, p_starts_on date, p_ends_on date)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  group_zone text;
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  select time_zone into strict group_zone from public.groups where id = p_group_id;
  if exists (select 1 from private.group_seasons where group_id = p_group_id and starts_on >= p_starts_on) then
    raise exception 'The start date must be after the last season start.' using errcode = '22023';
  end if;
  perform private.validate_group_season_dates(p_group_id, null, p_starts_on, p_ends_on);
  return jsonb_build_object(
    'retroactive', p_starts_on < (current_timestamp at time zone group_zone)::date,
    'match_count', (
      select count(*) from private.published_match_dates
      where group_id = p_group_id and played_date >= p_starts_on
        and (p_ends_on is null or played_date <= p_ends_on)
    )
  );
end;
$$;

create function public.preview_group_season(p_group_id uuid, p_starts_on date, p_ends_on date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select private.group_season_window_impact(p_group_id, p_starts_on, p_ends_on);
$$;

create function public.start_group_season(
  p_group_id uuid, p_name text, p_starts_on date, p_expected_match_count integer, p_ends_on date
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  season_id uuid;
  impact jsonb;
  clean_name text := btrim(p_name);
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  perform 1 from public.groups where id = p_group_id for update;
  impact := private.group_season_window_impact(p_group_id, p_starts_on, p_ends_on);
  if clean_name is null or char_length(clean_name) not between 1 and 100 then
    raise exception 'Enter a season name with 1–100 characters.' using errcode = '22023';
  end if;
  if ((impact->>'retroactive')::boolean or (impact->>'match_count')::integer > 0
      or p_expected_match_count is not null)
    and p_expected_match_count is distinct from (impact->>'match_count')::integer then
    raise exception 'Published matches changed or the season needs confirmation. Review the preview again.' using errcode = '40001';
  end if;
  insert into private.group_seasons(group_id, name, starts_on, ends_on)
  values (p_group_id, clean_name, p_starts_on, p_ends_on) returning id into season_id;
  return jsonb_build_object('id', season_id);
end;
$$;

create or replace function public.preview_group_season(p_group_id uuid, p_starts_on date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.preview_group_season(p_group_id, p_starts_on, null::date);
$$;

create or replace function public.start_group_season(
  p_group_id uuid, p_name text, p_starts_on date, p_expected_match_count integer default null
) returns jsonb language sql security definer set search_path = '' as $$
  select public.start_group_season(p_group_id, p_name, p_starts_on, p_expected_match_count, null::date);
$$;

create or replace function public.get_group_season(p_group_id uuid, p_season_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.name, 'starts_on', s.starts_on, 'ends_on', s.ends_on, 'version', s.version
  ) from private.editable_group_season(p_group_id, p_season_id) s;
$$;

create function private.edited_season_match_count(
  p_season private.group_seasons, p_starts_on date, p_ends_on date
) returns integer
language plpgsql stable set search_path = '' as $$
begin
  if (p_starts_on, p_ends_on) is not distinct from (p_season.starts_on, p_season.ends_on) then
    return 0;
  end if;
  perform private.validate_group_season_dates(p_season.group_id, p_season.id, p_starts_on, p_ends_on);

  return (
    with adjusted_seasons as materialized (
      select id,
        case when id = p_season.id then p_starts_on else starts_on end as starts_on,
        case when id = p_season.id then p_ends_on else ends_on end as ends_on
      from private.group_seasons where group_id = p_season.group_id
    )
    select count(*)::integer
    from private.published_match_seasons m
    left join lateral (
      select id, ends_on from adjusted_seasons where starts_on <= m.played_date
      order by starts_on desc limit 1
    ) candidate on true
    where m.group_id = p_season.group_id
      and m.played_date >= least(p_starts_on, p_season.starts_on)
      and (case when m.season_id not like 'legacy:%' then m.season_id end) is distinct from
        (case when candidate.ends_on is null or m.played_date <= candidate.ends_on then candidate.id::text end)
  );
end;
$$;

create function public.preview_group_season_edit(
  p_group_id uuid, p_season_id uuid, p_starts_on date, p_expected_version integer, p_ends_on date
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  season private.group_seasons := private.editable_group_season(p_group_id, p_season_id);
begin
  if season.version is distinct from p_expected_version then
    raise exception 'This season changed. Reopen the editor to load the latest values.' using errcode = '40001';
  end if;
  return jsonb_build_object('match_count', private.edited_season_match_count(season, p_starts_on, p_ends_on));
end;
$$;

create function public.update_group_season(
  p_group_id uuid, p_season_id uuid, p_name text, p_starts_on date,
  p_expected_version integer, p_expected_match_count integer, p_ends_on date
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  season private.group_seasons;
  match_count integer;
  clean_name text := btrim(p_name);
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  perform 1 from public.groups where id = p_group_id for update;
  season := private.editable_group_season(p_group_id, p_season_id);
  if season.version is distinct from p_expected_version then
    raise exception 'This season changed. Reopen the editor to load the latest values.' using errcode = '40001';
  end if;
  if clean_name is null or char_length(clean_name) not between 1 and 100 then
    raise exception 'Enter a season name with 1–100 characters.' using errcode = '22023';
  end if;
  match_count := private.edited_season_match_count(season, p_starts_on, p_ends_on);
  if (p_starts_on, p_ends_on) is distinct from (season.starts_on, season.ends_on)
    and p_expected_match_count is distinct from match_count then
    raise exception 'Published matches changed or the date change needs confirmation. Review the preview again.' using errcode = '40001';
  end if;
  if (season.name, season.starts_on, season.ends_on) is distinct from (clean_name, p_starts_on, p_ends_on) then
    update private.group_seasons set name = clean_name, starts_on = p_starts_on, ends_on = p_ends_on, version = version + 1
    where id = season.id;
  end if;
  return jsonb_build_object('id', season.id);
end;
$$;

create or replace function public.preview_group_season_edit(
  p_group_id uuid, p_season_id uuid, p_starts_on date, p_expected_version integer
) returns jsonb language sql stable security definer set search_path = '' as $$
  select public.preview_group_season_edit(p_group_id, p_season_id, p_starts_on, p_expected_version, s.ends_on)
  from private.editable_group_season(p_group_id, p_season_id) s;
$$;

create or replace function public.update_group_season(
  p_group_id uuid, p_season_id uuid, p_name text, p_starts_on date,
  p_expected_version integer, p_expected_match_count integer default null
) returns jsonb language sql security definer set search_path = '' as $$
  select public.update_group_season(
    p_group_id, p_season_id, p_name, p_starts_on, p_expected_version, p_expected_match_count, s.ends_on
  ) from private.editable_group_season(p_group_id, p_season_id) s;
$$;

revoke all on function private.validate_group_season_dates(uuid, uuid, date, date),
  private.group_season_window_impact(uuid, date, date),
  private.edited_season_match_count(private.group_seasons, date, date)
  from public, anon, authenticated;
revoke all on function public.preview_group_season(uuid, date, date),
  public.start_group_season(uuid, text, date, integer, date),
  public.preview_group_season_edit(uuid, uuid, date, integer, date),
  public.update_group_season(uuid, uuid, text, date, integer, integer, date)
  from public, anon, authenticated;
grant execute on function public.preview_group_season(uuid, date, date),
  public.start_group_season(uuid, text, date, integer, date),
  public.preview_group_season_edit(uuid, uuid, date, integer, date),
  public.update_group_season(uuid, uuid, text, date, integer, integer, date)
  to authenticated;

notify pgrst, 'reload schema';
commit;
