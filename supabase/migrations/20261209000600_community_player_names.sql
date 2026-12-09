begin;

lock table public.players in access exclusive mode;

create table private.community_player_name_aliases (
  player_id uuid not null references public.players(id),
  normalized_name text not null,
  primary key(player_id,normalized_name)
);
alter table private.community_player_name_aliases enable row level security;
revoke all on private.community_player_name_aliases from public,anon,authenticated;

-- Existing identities predate the shared name. Use the lowest active registration
-- number so later imports do not choose the name during this backfill.
with initial_names as (
  select distinct on (community_person_id) community_person_id,name
  from public.players where community_person_id is not null and deleted_at is null
  order by community_person_id,display_number
)
update private.community_people cp set name=i.name
from initial_names i where i.community_person_id=cp.id and cp.name is distinct from i.name;

do $$
begin
  if exists (
    select 1 from public.players p
    left join private.community_people cp on cp.id=p.community_person_id
    where p.deleted_at is null
    group by p.group_id,private.normalize_player_name(coalesce(cp.name,p.name))
    having count(*)>1
  ) then
    raise exception 'Two different players would have the same name in a group. Review those identities before sharing names.' using errcode='23505';
  end if;
end;
$$;

-- The final names have been checked. Rebuild the index after the single update
-- so it also accepts name swaps between distinct rows during this backfill.
drop index public.players_active_name_key;
insert into private.community_player_name_aliases(player_id,normalized_name)
select p.id,p.normalized_name from public.players p join private.community_people cp on cp.id=p.community_person_id
where p.normalized_name is distinct from private.normalize_player_name(cp.name);
update public.players p set name=cp.name,version=p.version+1
from private.community_people cp where p.community_person_id=cp.id and p.name is distinct from cp.name;
create unique index players_active_name_key on public.players(group_id,normalized_name) where deleted_at is null;

create function private.enforce_community_player_name() returns trigger
language plpgsql security definer set search_path='' as $$
declare shared_name text;
begin
  if new.community_person_id is null then return new; end if;
  select name into shared_name from private.community_people where id=new.community_person_id;
  if new.community_person_id is distinct from old.community_person_id then
    new.name:=shared_name;
    if new.name is distinct from old.name then new.version:=old.version+1; end if;
  elsif new.name is distinct from shared_name then
    raise exception 'Edit this player’s name in the community profile.' using errcode='42501';
  end if;
  return new;
end;
$$;

create trigger enforce_community_player_name before update of name,community_person_id on public.players
  for each row execute function private.enforce_community_player_name();

create function private.remember_community_player_name() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.community_player_name_aliases values(old.id,old.normalized_name) on conflict do nothing;
  return null;
end;
$$;

create trigger remember_community_player_name after update on public.players
  for each row when (old.community_person_id is not null and old.normalized_name is distinct from new.normalized_name)
  execute function private.remember_community_player_name();

create or replace function public.get_community_player_profile_for_edit(p_group_id uuid,p_player_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('version',cp.profile_version,'shared',jsonb_build_object('name',cp.name) || cp.profile_defaults || cp.profile_fields,
    'memberships',(
      select coalesce(jsonb_agg(jsonb_build_object('player_id',member.id,'group_name',g.name,
        'name',member.name,'sex',member.sex,'preferred_positions',member.preferred_positions) order by g.name,g.id),'[]'::jsonb)
      from public.players member join public.groups g on g.id=member.group_id
      where member.community_person_id=cp.id and member.deleted_at is null and g.community_id=cp.community_id
    ))
  from public.players p join public.groups g on g.id=p.group_id
  join private.community_people cp on cp.id=p.community_person_id and cp.community_id=g.community_id
  where p.id=p_player_id and p.group_id=p_group_id and p.deleted_at is null
    and private.is_community_admin(cp.community_id);
$$;

create or replace function public.save_community_player_profile_fields(
  p_group_id uuid,p_player_id uuid,p_changes jsonb,p_expected jsonb
) returns void
language plpgsql security definer set search_path='' as $$
declare community_uuid uuid; person_uuid uuid; positions text[]; current_profile jsonb; shared_name text;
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
    or (p_changes - array['name','sex','preferred_positions'])<>'{}'::jsonb
    or (p_changes->>'sex' is not null and p_changes->>'sex' not in ('female','male','other')) then
    raise exception 'Choose valid shared profile fields.' using errcode='22023';
  end if;
  if p_changes ? 'name' then
    shared_name:=regexp_replace(btrim(p_changes->>'name'),'\s+',' ','g');
    if jsonb_typeof(p_changes->'name') is distinct from 'string'
      or char_length(shared_name) not between 1 and 60 then
      raise exception 'Enter a player name with 1–60 characters.' using errcode='22023';
    end if;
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
  if shared_name is not null and exists (
    select 1 from public.players member join public.players other on other.group_id=member.group_id
    where member.community_person_id=person_uuid and member.deleted_at is null
      and other.id<>member.id and other.deleted_at is null
      and other.normalized_name=private.normalize_player_name(shared_name)
  ) then
    raise exception 'Another player with this name is already registered in a linked group.' using errcode='23505';
  end if;
  p_changes:=p_changes-'name';
  update private.community_people
    set name=coalesce(shared_name,name), profile_fields=profile_fields || p_changes, profile_version=profile_version+1
  where id=person_uuid and community_id=community_uuid
    and (profile_fields || p_changes is distinct from profile_fields or coalesce(shared_name,name) is distinct from name);
  if shared_name is not null then
    update public.players set name=shared_name,version=version+1
    where community_person_id=person_uuid and name is distinct from shared_name;
  end if;
end;
$$;

-- Current registries are also the source for new lineups and the court cache.
create or replace function public.get_group_registry(p_group_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_group public.groups;
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can synchronize players.' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id=p_group_id;
  return jsonb_build_object('group',to_jsonb(v_group),'players',(
    select coalesce(jsonb_agg(
      to_jsonb(p) || coalesce(cp.profile_defaults || cp.profile_fields,'{}'::jsonb) order by p.name,p.id
    ),'[]'::jsonb)
    from public.players p
    left join private.community_people cp on cp.id=p.community_person_id and cp.community_id=v_group.community_id
    where p.group_id=p_group_id and p.deleted_at is null
  ),'deleted_player_ids',(
    select coalesce(jsonb_agg(id),'[]'::jsonb) from public.players where group_id=p_group_id and deleted_at is not null
  ));
end;
$$;

-- Older group editors still send profile fields. Keep their category edits working
-- and leave community fields to the shared editor. New registrations can seed them.
alter function public.save_group_player_profile(uuid,uuid,text,text,text,text[],integer) set schema private;
create function public.save_group_player_profile(
  p_group_id uuid,p_player_id uuid,p_name text,p_category text,p_sex text,p_preferred_positions text[],
  p_expected_version integer default null
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member public.players;
begin
  perform 1 from public.groups where id=p_group_id for update;
  select * into member from public.players where group_id=p_group_id and id=p_player_id;
  if member.community_person_id is not null then
    p_sex:=member.sex;
    p_preferred_positions:=member.preferred_positions;
  end if;
  return private.save_group_player_profile(
    p_group_id,p_player_id,p_name,p_category,p_sex,p_preferred_positions,p_expected_version);
end;
$$;

create or replace function private.match_player(p_group uuid,p_hint text,p_name text,p_day uuid) returns jsonb
language plpgsql set search_path='' as $$
declare person public.players; clean text := regexp_replace(btrim(p_name),'\s+',' ','g');
begin
  if clean is null or char_length(clean) not between 1 and 60 then raise exception 'Each player needs a name with 1–60 characters.'; end if;
  -- A hint is useful only when its group and recorded name agree. Never merge by first name.
  select * into person from public.players p where p.group_id=p_group and p.id::text=p_hint and (
    p.normalized_name=private.normalize_player_name(clean) or exists(
      select 1 from private.community_player_name_aliases a
      where a.player_id=p.id and a.normalized_name=private.normalize_player_name(clean)
    ) or exists(
      select 1 from private.day_lineups l cross join lateral jsonb_array_elements((l.lineup->'A'->'players')||(l.lineup->'B'->'players')) entry
      where l.day_id=p_day and entry->>'id'=p_hint and entry->>'name'=p_name
    )
  );
  if not found then
    select * into person from public.players where group_id=p_group and deleted_at is null and normalized_name=private.normalize_player_name(clean);
  end if;
  if not found then
    insert into public.players(group_id,name,category) values(p_group,clean,'sub') returning * into person;
  end if;
  return jsonb_build_object('id',person.id,'name',p_name);
end;
$$;

create or replace function public.sync_group_player(p_group_id uuid,p_player_id uuid,p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text := regexp_replace(btrim(p_name),'\s+',' ','g');
  v_normalized text;
  v_player public.players;
begin
  perform 1 from public.groups where id=p_group_id for update;
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can synchronize players.' using errcode = '42501';
  end if;
  if p_player_id is null or v_name is null or char_length(v_name) not between 1 and 60 then
    raise exception 'Provide a player ID and a name with 1–60 characters.' using errcode = '22023';
  end if;
  v_normalized := private.normalize_player_name(v_name);
  select * into v_player from public.players where id=p_player_id;
  if found then
    if v_player.group_id<>p_group_id then raise exception 'This player ID belongs to another group.' using errcode='23505'; end if;
    if v_player.deleted_at is not null then raise exception 'This player was deleted by an administrator. Refresh the registry.' using errcode='P0002'; end if;
    return jsonb_build_object('status',case when v_player.normalized_name=v_normalized or exists(
      select 1 from private.community_player_name_aliases
      where player_id=v_player.id and normalized_name=v_normalized
    ) then 'saved' else 'identity_conflict' end,'player',to_jsonb(v_player));
  end if;
  select * into v_player from public.players where group_id=p_group_id and deleted_at is null and
    (normalized_name=v_normalized or (position(' ' in v_normalized)=0 and split_part(normalized_name,' ',1)=v_normalized)) order by id limit 1;
  if found then return jsonb_build_object('status','name_conflict','player',to_jsonb(v_player)); end if;
  insert into public.players(id,group_id,name) values(p_player_id,p_group_id,v_name) returning * into v_player;
  return jsonb_build_object('status','saved','player',to_jsonb(v_player));
end;
$$;

-- Current lineups show the community name. Prior lineup versions remain snapshots.
create function private.with_current_lineup_names(p_group_id uuid,p_lineup jsonb) returns jsonb
language sql stable strict set search_path='' as $$
  select jsonb_object_agg(team,jsonb_set(p_lineup->team,'{players}',(
    select coalesce(jsonb_agg(case when p.id is null then slot
      else jsonb_set(slot,'{name}',to_jsonb(p.name)) end order by position),'[]'::jsonb)
    from jsonb_array_elements(p_lineup->team->'players') with ordinality as slots(slot,position)
    left join public.players p on p.id=(slot->>'id')::uuid and p.group_id=p_group_id
      and p.community_person_id is not null and p.deleted_at is null
  )))
  from (values ('A'),('B')) teams(team);
$$;

create or replace function public.get_game_day(p_day_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare d private.game_days; active_code text;
begin
  select * into d from private.game_days where id=p_day_id;
  if not found or not private.is_group_admin(d.group_id) then raise exception 'Only group administrators can manage game days.' using errcode='42501'; end if;
  select c.code into active_code from private.game_day_codes c where c.day_id=d.id;
  return jsonb_build_object('day',to_jsonb(d)-'code_hash','active_code',
    case
      when d.code_hash is null then jsonb_build_object('status','none')
      when active_code is null then jsonb_build_object('status','legacy')
      else jsonb_build_object('status','available','code',active_code)
    end,
    'lineup',(select case when d.state='open' then private.with_current_lineup_names(d.group_id,lineup) else lineup end
      from private.day_lineups where day_id=d.id and version=d.lineup_version),
    'lineups',(select coalesce(jsonb_agg(to_jsonb(l) order by version),'[]'::jsonb) from private.day_lineups l where day_id=d.id),
    'receipts',(select coalesce(jsonb_agg(to_jsonb(r) order by received_at,id),'[]'::jsonb) from private.day_receipts r where day_id=d.id),
    'history',(select coalesce(jsonb_agg(to_jsonb(a) order by version desc),'[]'::jsonb) from private.day_audit a where day_id=d.id));
end;
$$;

create or replace function public.redeem_day_code(p_code text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare d private.game_days; g public.groups; scoreboard_lineup jsonb;
begin
  select * into d from private.game_days where code_hash=sha256(convert_to(private.normalize_day_code(p_code),'UTF8'));
  if not found then raise exception 'Code is invalid or revoked.' using errcode='42501'; end if;
  select * into g from public.groups where id=d.group_id;
  select jsonb_object_agg(team, jsonb_build_object('name',l.lineup->team->'name','players',(
    select jsonb_agg(person-'role' order by position)
    from jsonb_array_elements(l.lineup->team->'players') with ordinality as p(person,position)
  ))) into scoreboard_lineup
  from (
    select case when d.state='open' then private.with_current_lineup_names(g.id,lineup) else lineup end as lineup
    from private.day_lineups where day_id=d.id and version=d.lineup_version
  ) l cross join (values ('A'),('B')) as teams(team);
  return jsonb_build_object('day_id',d.id,'group_id',g.id,'group_name',g.name,'time_zone',g.time_zone,'play_date',d.play_date,'lineup_version',d.lineup_version,
    'lineup',scoreboard_lineup);
end;
$$;

revoke all on function private.enforce_community_player_name(),
  private.remember_community_player_name(),private.with_current_lineup_names(uuid,jsonb),
  private.save_group_player_profile(uuid,uuid,text,text,text,text[],integer),
  public.save_group_player_profile(uuid,uuid,text,text,text,text[],integer) from public,anon,authenticated;
grant execute on function public.save_group_player_profile(uuid,uuid,text,text,text,text[],integer) to authenticated;

notify pgrst, 'reload schema';
commit;
