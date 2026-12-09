begin;

create table private.community_player_merges (
  source_person_id uuid primary key references private.community_people(id),
  kept_person_id uuid not null references private.community_people(id),
  community_id uuid not null references public.communities(id),
  merged_by uuid not null references auth.users(id),
  merged_at timestamptz not null default now(),
  preview jsonb not null
);
alter table private.community_player_merges enable row level security;
revoke all on private.community_player_merges from public, anon, authenticated;

create index players_by_community_person_idx on public.players(community_person_id)
where community_person_id is not null;

create or replace function private.link_community_player() returns trigger
language plpgsql security definer set search_path='' as $$
declare c uuid;
begin
  select community_id into c from public.groups where id=new.group_id for key share;
  if c is null then
    if new.community_person_id is not null then raise exception 'Player does not belong to this community.'; end if;
    return new;
  end if;
  if new.community_person_id is null then
    insert into private.community_people(community_id,name) values(c,new.name) returning id into new.community_person_id;
  elsif not exists(select 1 from private.community_people where id=new.community_person_id and community_id=c) then
    raise exception 'Player does not belong to this community.' using errcode='42501';
  elsif exists(select 1 from private.community_player_merges where source_person_id=new.community_person_id) then
    raise exception 'This player was merged. Refresh the community player catalog.' using errcode='22023';
  end if;
  return new;
end;
$$;

create function public.search_community_player_memberships(p_community_id uuid,p_query text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not private.is_community_admin(p_community_id) then
    raise exception 'Only community administrators can review community players.' using errcode='42501';
  end if;
  p_query:=btrim(p_query);
  if p_query is null or char_length(p_query) not between 1 and 120 then
    raise exception 'Enter a player name or ID to search.' using errcode='22023';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(result) order by result.name,result.group_name,result.player_id),'[]'::jsonb)
    from (
      select p.id as player_id,p.display_id,p.name,p.category,p.community_person_id as person_id,
        g.id as group_id,g.display_id as group_display_id,g.name as group_name
      from public.players p join public.groups g on g.id=p.group_id
      where g.community_id=p_community_id and p.deleted_at is null and p.community_person_id is not null
        and (p.display_id=upper(p_query) or p.id::text=lower(p_query)
          or strpos(private.normalize_player_name(p.name),private.normalize_player_name(p_query))>0)
      order by p.name,g.name,p.id limit 50
    ) result);
end;
$$;

create function public.preview_community_player_merge(
  p_community_id uuid,p_kept_person_id uuid,p_source_person_id uuid
) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare previous_merge private.community_player_merges;
begin
  if not private.is_community_admin(p_community_id) then
    raise exception 'Only community administrators can merge community players.' using errcode='42501';
  end if;
  if p_kept_person_id is null or p_source_person_id is null or p_kept_person_id=p_source_person_id then
    raise exception 'Choose two different community players.' using errcode='22023';
  end if;
  if (select count(*) from private.community_people
    where community_id=p_community_id and id in (p_kept_person_id,p_source_person_id))<>2 then
    raise exception 'Both players must belong to this community.' using errcode='42501';
  end if;
  select * into previous_merge from private.community_player_merges
    where community_id=p_community_id and source_person_id=p_source_person_id;
  if found and previous_merge.kept_person_id=p_kept_person_id then
    return previous_merge.preview || jsonb_build_object('already_merged',true);
  end if;
  if exists(select 1 from private.community_player_merges
    where source_person_id in (p_kept_person_id,p_source_person_id)) then
    raise exception 'A selected player has already been merged. Search again.' using errcode='22023';
  end if;
  return (with memberships as (
    select p.id as player_id,p.display_id,p.name,p.category,p.version,p.deleted_at,
      p.community_person_id as person_id,g.id as group_id,g.display_id as group_display_id,g.name as group_name
    from public.players p join public.groups g on g.id=p.group_id
    where g.community_id=p_community_id and p.community_person_id in (p_kept_person_id,p_source_person_id)
  ) select jsonb_build_object(
    'kept_person_id',p_kept_person_id,'source_person_id',p_source_person_id,'already_merged',false,
    'memberships',coalesce((select jsonb_agg(to_jsonb(m) order by m.group_id,m.player_id) from memberships m),'[]'::jsonb),
    'conflicts',coalesce((select jsonb_agg(d.group_id order by d.group_id)
      from (select group_id from memberships group by group_id having count(*)>1) d),'[]'::jsonb)
  ));
end;
$$;

create function public.confirm_community_player_merge(
  p_community_id uuid,p_kept_person_id uuid,p_source_person_id uuid,p_preview jsonb
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare current_preview jsonb;
begin
  if not private.is_community_admin(p_community_id) then
    raise exception 'Only community administrators can merge community players.' using errcode='42501';
  end if;
  -- Group creation and membership writers take these same row locks.
  perform 1 from public.communities where id=p_community_id for update;
  perform 1 from public.groups where community_id=p_community_id order by id for update;
  current_preview:=public.preview_community_player_merge(p_community_id,p_kept_person_id,p_source_person_id);
  if (current_preview->>'already_merged')::boolean then return current_preview; end if;
  if current_preview is distinct from p_preview then
    raise exception 'The player memberships changed. Review a new preview.' using errcode='40001';
  end if;
  if jsonb_array_length(current_preview->'conflicts')>0 then
    raise exception 'Both players have a membership in the same group. Review the conflicting registrations.' using errcode='23505';
  end if;
  if not exists(select 1 from public.players where community_person_id=p_kept_person_id)
    or not exists(select 1 from public.players where community_person_id=p_source_person_id) then
    raise exception 'Both players must have at least one membership.' using errcode='22023';
  end if;
  update public.players set community_person_id=p_kept_person_id where community_person_id=p_source_person_id;
  insert into private.community_player_merges(source_person_id,kept_person_id,community_id,merged_by,preview)
    values(p_source_person_id,p_kept_person_id,p_community_id,auth.uid(),current_preview);
  return current_preview || jsonb_build_object('already_merged',true);
end;
$$;

create function private.public_linked_player_groups(p_group_id uuid,p_person_id uuid) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('group_id',g.display_id,'group_name',g.name,'player_id',p.display_id)
    order by g.name,g.id),'[]'::jsonb)
  from public.players p join public.groups g on g.id=p.group_id
  where p.community_person_id=p_person_id and g.id<>p_group_id
    and g.community_id=(select community_id from public.groups where id=p_group_id)
    and exists(
      select 1 from public.set_players sp join public.matches m on m.id=sp.match_id
      where sp.player_id=p.id and m.group_id=g.id and m.published
        and exists(select 1 from public.match_points pt where pt.match_id=sp.match_id and pt.set_number=sp.set_number)
      union all
      select 1 from public.match_player_totals t join public.matches m on m.id=t.match_id
      where t.player_id=p.id and m.group_id=g.id and m.published
    );
$$;

revoke all on function private.public_linked_player_groups(uuid,uuid),
  public.search_community_player_memberships(uuid,text),
  public.preview_community_player_merge(uuid,uuid,uuid),
  public.confirm_community_player_merge(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.search_community_player_memberships(uuid,text),
  public.preview_community_player_merge(uuid,uuid,uuid),
  public.confirm_community_player_merge(uuid,uuid,uuid,jsonb) to authenticated;

create or replace function public.public_player_season_profile(p_group_id uuid,p_player_ref text,p_season_id text default null,p_page integer default 1,p_page_size integer default 5) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare person public.players; g public.groups; summary jsonb; stats jsonb;
begin
  select * into g from public.groups where id=p_group_id;
  if not found then raise exception 'Group not found.' using errcode='P0002'; end if;
  select * into person from public.players p where p.group_id=g.id and (p.id::text=lower(p_player_ref) or p.display_id=upper(p_player_ref));
  if not found then raise exception 'Player not found in this group.' using errcode='P0002'; end if;
  if person.deleted_at is not null and not exists(
    select 1 from public.set_players sp join public.matches m on m.id=sp.match_id where sp.player_id=person.id and m.group_id=g.id and m.published
      and exists(select 1 from public.match_points pt where pt.match_id=sp.match_id and pt.set_number=sp.set_number)
    union all select 1 from public.match_player_totals t join public.matches m on m.id=t.match_id where t.player_id=person.id and m.group_id=g.id and m.published
  ) then raise exception 'Player not found in this group.' using errcode='P0002'; end if;
  if p_page is null or p_page not between 1 and 100000 or p_page_size is null or p_page_size not in (5,10,25) then raise exception 'Invalid player match page.' using errcode='22023'; end if;
  summary:=public.public_group_season_summary(g.id,p_season_id,1);
  select value into stats from jsonb_array_elements(summary->'players') where value->>'id'=person.id::text;
  stats:=coalesce(stats,jsonb_build_object('points',0,'matches',0,'wins',0,'days',0,'sets_played',0,'points_per_set',null));
  return private.with_draw_results((with season_matches as (
    select * from private.matches_in_season(g.id, summary->'catalog'->'selection'->>'id')
  ), participation_rows as (
    select sp.match_id,sp.team,case when m.decided_at is null or sp.set_number<=m.decided_at then sp.team end as result_team
      from public.set_players sp join season_matches m on m.id=sp.match_id where sp.player_id=person.id
      and exists(select 1 from public.match_points pt where pt.match_id=sp.match_id and pt.set_number=sp.set_number)
    union all select t.match_id,t.team,t.result_team from public.match_player_totals t join season_matches m on m.id=t.match_id where t.player_id=person.id
  ), participation as (
    select match_id,jsonb_agg(distinct team order by team) as teams,count(distinct result_team) as result_teams,min(result_team) as sole_team
    from participation_rows group by match_id
  ), played_matches as (
    select m.*,p.teams,case when m.winner is null then 'unfinished' when p.result_teams>1 then 'mixed' when p.result_teams=0 then case when m.entry_mode='summary' then 'unassigned' else 'training' end when p.sole_team=m.winner then 'win' else 'loss' end as player_result,
      (select count(*) from public.match_points pt where pt.match_id=m.id and pt.player_id=person.id and not pt.is_opponent_error)+
      (select coalesce(sum(t.points),0) from public.match_player_totals t where t.match_id=m.id and t.player_id=person.id) as player_points
    from season_matches m join participation p on p.match_id=m.id
  ), page_matches as (
    select * from played_matches order by played_at desc,id desc limit p_page_size offset ((p_page-1)*p_page_size)
  ) select jsonb_build_object(
    'group',summary->'group','catalog',summary->'catalog',
    'linked_groups',private.public_linked_player_groups(g.id,person.community_person_id),

    'player',jsonb_build_object('id',person.id,'display_id',person.display_id,'name',person.name,'category',person.category,'sex',person.sex,'preferred_positions',person.preferred_positions,'removed',person.deleted_at is not null),
    'statistics',jsonb_build_object('points',stats->'points','matches',stats->'matches','wins',stats->'wins','days',stats->'days',
      'sets_played',stats->'sets_played','points_per_set',stats->'points_per_set','attendance_day_count',summary->'attendance_day_count'),
    'page',p_page,'page_size',p_page_size,'match_count',(select count(*) from played_matches),
    'matches',coalesce((select jsonb_agg(jsonb_build_object(
      'id',m.id,'entry_mode',m.entry_mode,'player_totals_recorded',m.player_totals_recorded,'played_on',m.played_on,'started_at',m.started_at,'closed_at',m.closed_at,'played_date',m.played_date,
      'team_a_name',coalesce(m.snapshot->>'team_a_name','Team 1'),'team_b_name',coalesce(m.snapshot->>'team_b_name','Team 2'),
      'sets_a',m.sets_a,'sets_b',m.sets_b,'winner',m.winner,'decided_at',m.decided_at,
      'player_points',m.player_points,'player_teams',m.teams,'player_result',m.player_result,
      'sets',(select coalesce(jsonb_agg(jsonb_build_object('number',s.set_number,'score_a',s.score_a,'score_b',s.score_b) order by s.set_number),'[]'::jsonb) from public.match_sets s where s.match_id=m.id)
    ) order by m.played_at desc,m.id desc) from page_matches m),'[]'::jsonb))));
end;
$$;

notify pgrst, 'reload schema';
commit;
