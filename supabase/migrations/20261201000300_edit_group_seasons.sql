begin;

alter table private.group_seasons add column version integer not null default 1;

create function private.editable_group_season(p_group_id uuid, p_season_id uuid)
returns private.group_seasons
language plpgsql stable set search_path = '' as $$
declare
  season private.group_seasons;
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can manage seasons.' using errcode = '42501';
  end if;
  select * into season from private.group_seasons where group_id = p_group_id and id = p_season_id;
  if not found then
    raise exception 'Season not found in this group.' using errcode = 'P0002';
  end if;
  return season;
end;
$$;

create function private.edited_season_match_count(p_season private.group_seasons, p_starts_on date)
returns integer
language plpgsql stable set search_path = '' as $$
begin
  if p_starts_on is null or p_starts_on not between date '0001-01-01' and date '9999-12-31' then
    raise exception 'Choose a valid start date.' using errcode = '22023';
  end if;
  if p_starts_on = p_season.starts_on then return 0; end if;
  if exists (
    select 1 from private.group_seasons
    where group_id = p_season.group_id and starts_on = p_starts_on and id <> p_season.id
  ) then
    raise exception 'Another season already starts on this date.' using errcode = '23505';
  end if;

  return (
    with adjusted_seasons as materialized (
      select id, case when id = p_season.id then p_starts_on else starts_on end as starts_on
      from private.group_seasons where group_id = p_season.group_id
    )
    select count(*)::integer
    from private.published_match_seasons m
    left join lateral (
      select id from adjusted_seasons where starts_on <= m.played_date
      order by starts_on desc limit 1
    ) candidate on true
    where m.group_id = p_season.group_id
      and m.played_date >= least(p_starts_on, p_season.starts_on)
      and (case when m.season_id not like 'legacy:%' then m.season_id end)
        is distinct from candidate.id::text
  );
end;
$$;

create function public.get_group_season(p_group_id uuid, p_season_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'name', s.name, 'starts_on', s.starts_on, 'version', s.version)
  from private.editable_group_season(p_group_id, p_season_id) s;
$$;

create function public.preview_group_season_edit(
  p_group_id uuid, p_season_id uuid, p_starts_on date, p_expected_version integer
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  season private.group_seasons := private.editable_group_season(p_group_id, p_season_id);
begin
  if season.version is distinct from p_expected_version then
    raise exception 'This season changed. Reopen the editor to load the latest values.' using errcode = '40001';
  end if;
  return jsonb_build_object('match_count', private.edited_season_match_count(season, p_starts_on));
end;
$$;

create function public.update_group_season(
  p_group_id uuid, p_season_id uuid, p_name text, p_starts_on date,
  p_expected_version integer, p_expected_match_count integer default null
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
  match_count := private.edited_season_match_count(season, p_starts_on);
  if p_starts_on <> season.starts_on and p_expected_match_count is distinct from match_count then
    raise exception 'Published matches changed or the date needs confirmation. Review the preview again.' using errcode = '40001';
  end if;
  if (season.name, season.starts_on) is distinct from (clean_name, p_starts_on) then
    update private.group_seasons set name = clean_name, starts_on = p_starts_on, version = version + 1
    where id = season.id;
  end if;
  return jsonb_build_object('id', season.id);
end;
$$;

revoke all on function private.editable_group_season(uuid, uuid),
  private.edited_season_match_count(private.group_seasons, date) from public, anon, authenticated;
revoke all on function public.get_group_season(uuid, uuid),
  public.preview_group_season_edit(uuid, uuid, date, integer),
  public.update_group_season(uuid, uuid, text, date, integer, integer) from public, anon, authenticated;
grant execute on function public.get_group_season(uuid, uuid),
  public.preview_group_season_edit(uuid, uuid, date, integer),
  public.update_group_season(uuid, uuid, text, date, integer, integer) to authenticated;

notify pgrst, 'reload schema';
commit;
