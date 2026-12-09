begin;

alter table private.community_people
  add column profile_defaults jsonb not null default '{}',
  add column profile_fields jsonb not null default '{}',
  add column profile_version integer not null default 1;

-- Choose a filled value for each field from the most complete active membership.
-- The lowest membership number breaks ties so the result is stable.
create function private.initialize_community_profile_fields(p_people uuid[]) returns void
language sql security definer set search_path='' as $$
  with defaults as (
    select p.community_person_id as person_id,
      jsonb_strip_nulls(jsonb_build_object(
        'sex',(jsonb_agg(p.sex order by cardinality(p.preferred_positions) desc,p.display_number)
          filter(where p.sex is not null))->0,
        'preferred_positions',(jsonb_agg(p.preferred_positions order by
          cardinality(p.preferred_positions) desc,(p.sex is not null) desc,p.display_number)
          filter(where cardinality(p.preferred_positions)>0))->0
      )) as fields
    from public.players p
    where p.community_person_id=any(p_people) and p.deleted_at is null
    group by p.community_person_id having count(*)>1
  )
  update private.community_people cp set profile_defaults=d.fields
  from defaults d where cp.id=d.person_id and cp.profile_defaults is distinct from d.fields;
$$;

select private.initialize_community_profile_fields(array(
  select community_person_id from public.players
  where community_person_id is not null and deleted_at is null
  group by community_person_id having count(*)>1
));

create function private.initialize_profile_after_membership_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    perform private.initialize_community_profile_fields(array(
      select distinct community_person_id from new_memberships where community_person_id is not null
    ));
  else
    perform private.initialize_community_profile_fields(array(
      select distinct n.community_person_id from new_memberships n join old_memberships o on o.id=n.id
      where n.community_person_id is not null and n.community_person_id is distinct from o.community_person_id
    ));
  end if;
  return null;
end;
$$;
create trigger initialize_profile_after_membership_insert after insert on public.players
  referencing new table as new_memberships for each statement execute function private.initialize_profile_after_membership_change();
create trigger initialize_profile_after_membership_update after update on public.players
  referencing old table as old_memberships new table as new_memberships
  for each statement execute function private.initialize_profile_after_membership_change();

create function public.get_community_player_profile_for_edit(p_group_id uuid,p_player_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('version',cp.profile_version,'shared',cp.profile_defaults || cp.profile_fields,
    'memberships',(
      select coalesce(jsonb_agg(jsonb_build_object('player_id',member.id,'group_name',g.name,
        'sex',member.sex,'preferred_positions',member.preferred_positions) order by g.name,g.id),'[]'::jsonb)
      from public.players member join public.groups g on g.id=member.group_id
      where member.community_person_id=cp.id and member.deleted_at is null and g.community_id=cp.community_id
    ))
  from public.players p join public.groups g on g.id=p.group_id
  join private.community_people cp on cp.id=p.community_person_id and cp.community_id=g.community_id
  where p.id=p_player_id and p.group_id=p_group_id and p.deleted_at is null
    and private.is_community_admin(cp.community_id);
$$;

create function public.save_community_player_profile_fields(
  p_group_id uuid,p_player_id uuid,p_changes jsonb,p_expected jsonb
) returns void
language plpgsql security definer set search_path='' as $$
declare community_uuid uuid; person_uuid uuid; positions text[]; current_profile jsonb;
begin
  select community_id into community_uuid from public.groups where id=p_group_id;
  if not private.is_community_admin(community_uuid) then
    raise exception 'Only community administrators can edit shared player profiles.' using errcode='42501';
  end if;
  perform 1 from public.communities where id=community_uuid for update;
  perform 1 from public.groups where community_id=community_uuid order by id for update;
  current_profile:=public.get_community_player_profile_for_edit(p_group_id,p_player_id);
  if current_profile is null then
    raise exception 'This player is no longer available. Refresh the profile.' using errcode='P0002';
  end if;
  if current_profile is distinct from p_expected then
    raise exception 'The player profile changed. Reopen the editor to review the current values.' using errcode='40001';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}'::jsonb
    or (p_changes - array['sex','preferred_positions'])<>'{}'::jsonb
    or (p_changes->>'sex' is not null and p_changes->>'sex' not in ('female','male','other')) then
    raise exception 'Choose valid shared profile fields.' using errcode='22023';
  end if;
  if p_changes ? 'preferred_positions' then
    if jsonb_typeof(p_changes->'preferred_positions') is distinct from 'array' then
      raise exception 'Choose valid preferred positions.' using errcode='22023';
    end if;
    positions:=array(select jsonb_array_elements_text(p_changes->'preferred_positions'));
    if not private.valid_player_positions(positions) then
      raise exception 'Choose valid preferred positions.' using errcode='22023';
    end if;
    p_changes:=p_changes || jsonb_build_object('preferred_positions',array(
      select code from unnest(array['S','MB','O','OH','LB']::text[]) with ordinality options(code,ord)
      where code=any(positions) order by ord));
  end if;
  select community_person_id into person_uuid from public.players where id=p_player_id and group_id=p_group_id;
  update private.community_people
    set profile_fields=profile_fields || p_changes, profile_version=profile_version+1
  where id=person_uuid and community_id=community_uuid and profile_fields || p_changes is distinct from profile_fields;
end;
$$;

create function private.with_community_profile_fields(p_profile jsonb) returns jsonb
language sql stable set search_path='' as $$
  select coalesce((
    select jsonb_set(p_profile,'{player}',(p_profile->'player') || cp.profile_defaults || cp.profile_fields)
    from public.players p join public.groups g on g.id=p.group_id
    join private.community_people cp on cp.id=p.community_person_id and cp.community_id=g.community_id
    where p.id=(p_profile->'player'->>'id')::uuid
  ),p_profile);
$$;

-- Preserve both profile RPCs and reuse the existing publication and statistics checks.
alter function public.public_player_season_profile(uuid,text,text,integer,integer) set schema private;
alter function public.public_player_profile(uuid,text,integer,text,integer,integer) set schema private;

create function public.public_player_season_profile(
  p_group_id uuid,p_player_ref text,p_season_id text default null,p_page integer default 1,p_page_size integer default 5
) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.with_community_profile_fields(
    private.public_player_season_profile(p_group_id,p_player_ref,p_season_id,p_page,p_page_size));
$$;

create function public.public_player_profile(
  p_group_id uuid,p_player_ref text,p_season integer default null,p_period text default 'all',
  p_page integer default 1,p_page_size integer default 5
) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.with_community_profile_fields(
    private.public_player_profile(p_group_id,p_player_ref,p_season,p_period,p_page,p_page_size));
$$;

revoke all on function private.initialize_community_profile_fields(uuid[]),
  private.initialize_profile_after_membership_change(), private.with_community_profile_fields(jsonb),
  private.public_player_season_profile(uuid,text,text,integer,integer),
  private.public_player_profile(uuid,text,integer,text,integer,integer),
  public.get_community_player_profile_for_edit(uuid,uuid),
  public.save_community_player_profile_fields(uuid,uuid,jsonb,jsonb),
  public.public_player_season_profile(uuid,text,text,integer,integer),
  public.public_player_profile(uuid,text,integer,text,integer,integer)
  from public,anon,authenticated;
grant execute on function public.get_community_player_profile_for_edit(uuid,uuid),
  public.save_community_player_profile_fields(uuid,uuid,jsonb,jsonb) to authenticated;
grant execute on function public.public_player_season_profile(uuid,text,text,integer,integer),
  public.public_player_profile(uuid,text,integer,text,integer,integer) to anon,authenticated;

notify pgrst, 'reload schema';
commit;
