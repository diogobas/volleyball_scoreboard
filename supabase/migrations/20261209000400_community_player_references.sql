begin;

create sequence private.community_player_display_number_seq as bigint;
alter table private.community_people add column display_number bigint;
alter sequence private.community_player_display_number_seq owned by private.community_people.display_number;

-- Retain one familiar reference per existing identity. Give retired or unused
-- identities their own numbers so later merges can keep earlier links valid.
update private.community_people cp
set display_number = membership.display_number
from (
  select community_person_id, min(display_number) as display_number
  from public.players where community_person_id is not null
  group by community_person_id
) membership
where cp.id=membership.community_person_id;

select setval('private.community_player_display_number_seq', greatest(
  coalesce((select max(display_number) from public.players),0)+1,1
),false);

update private.community_people
set display_number=nextval('private.community_player_display_number_seq')
where display_number is null;

alter table private.community_people
  alter column display_number set default nextval('private.community_player_display_number_seq'),
  alter column display_number set not null,
  add column display_id text generated always as ('P-' || display_number::text) stored,
  add unique (community_id, display_id);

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
    'community_player_ref',(select cp.display_id from private.community_people cp
      where cp.id=person.community_person_id and cp.community_id=g.community_id),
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

create function public.public_community_player_season_profile(
  p_community_ref text,p_player_ref text,p_group_ref text,
  p_season_id text default null,p_page integer default 1,p_page_size integer default 5
) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare selected_group_id uuid; membership_id uuid;
begin
  with recursive identity_path as (
    select cp.id, cp.community_id
    from private.community_people cp join public.communities c on c.id=cp.community_id
    where c.display_id=upper(p_community_ref) and cp.display_id=upper(p_player_ref)
    union
    select m.kept_person_id,i.community_id
    from identity_path i join private.community_player_merges m
      on m.source_person_id=i.id and m.community_id=i.community_id
  )
  select g.id,p.id into selected_group_id,membership_id
  from identity_path i
  join public.groups g on g.community_id=i.community_id and g.display_id=upper(p_group_ref)
  join public.players p on p.group_id=g.id and p.community_person_id=i.id;

  if not found then raise exception 'Player not found in this community and group.' using errcode='P0002'; end if;
  return public.public_player_season_profile(selected_group_id,membership_id::text,p_season_id,p_page,p_page_size);
end;
$$;

revoke all on function public.public_community_player_season_profile(text,text,text,text,integer,integer)
  from public,anon,authenticated;
grant execute on function public.public_community_player_season_profile(text,text,text,text,integer,integer)
  to anon,authenticated;

notify pgrst, 'reload schema';
commit;
