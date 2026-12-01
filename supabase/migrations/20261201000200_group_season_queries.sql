begin;

create function private.resolve_group_season(
  p_group_id uuid, p_season_id text, p_include_empty boolean
) returns jsonb
language sql stable security definer set search_path = '' as $$
  with matches as materialized (
    select season_id, played_date from private.published_match_seasons where group_id = p_group_id
  ), activity as (
    select season_id, max(played_date) as latest_match from matches group by season_id
  ), catalog as (
    select s.id::text as id, s.name, 'custom'::text as kind, a.latest_match,
      coalesce(a.latest_match, s.starts_on) as sort_date
    from private.group_seasons s left join activity a on a.season_id = s.id::text
    where s.group_id = p_group_id and (p_include_empty or a.latest_match is not null)
    union all
    select season_id,
      initcap(split_part(season_id, ':', 3)) || ' ' || split_part(season_id, ':', 2),
      'legacy', latest_match, latest_match
    from activity where season_id like 'legacy:%'
    union all
    select 'year:' || extract(year from played_date)::int,
      'All periods · ' || extract(year from played_date)::int, 'annual', max(played_date), max(played_date)
    from matches group by extract(year from played_date)
  ), requested as (
    select case when p_season_id like 'legacy:current:%' then
      'legacy:' || extract(year from current_timestamp at time zone g.time_zone)::int || ':' || split_part(p_season_id, ':', 3)
      else p_season_id end as id
    from public.groups g where g.id = p_group_id
  )
  select jsonb_build_object(
    'selection', coalesce(
      (select to_jsonb(c) from catalog c, requested r where c.id = r.id),
      (select to_jsonb(c) from catalog c where c.kind <> 'annual' and c.latest_match is not null
        order by c.latest_match desc, c.id limit 1)
    ),
    'options', coalesce((select jsonb_agg(to_jsonb(c) order by c.kind = 'annual', c.sort_date desc, c.id) from catalog c), '[]'::jsonb)
  );
$$;

create function private.matches_in_season(p_group_id uuid, p_season_id text)
returns setof private.published_match_seasons
language sql stable set search_path = '' as $$
  select m.* from private.published_match_seasons m
  where m.group_id = p_group_id and (
    m.season_id = p_season_id or 'year:' || extract(year from m.played_date)::int = p_season_id
  );
$$;

create function public.public_group_season_summary(
  p_group_id uuid, p_season_id text default null, p_page integer default 1, p_include_empty boolean default false
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_group public.groups;
  catalog jsonb;
begin
  select * into v_group from public.groups where id = p_group_id;
  if not found then raise exception 'Group not found.' using errcode = 'P0002'; end if;
  if p_include_empty and not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can view unpublished seasons.' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 then
    raise exception 'Invalid page.' using errcode = '22023';
  end if;
  catalog := private.resolve_group_season(p_group_id, p_season_id, p_include_empty is true);
  return private.with_draw_results((
    with season_matches as materialized (
      select * from private.matches_in_season(p_group_id, catalog->'selection'->>'id')
    ), participation_rows as (
      select sp.player_id,sp.match_id,sp.team,case when m.decided_at is null or sp.set_number<=m.decided_at then sp.team end as result_team from public.set_players sp join season_matches m on m.id=sp.match_id
      where exists(select 1 from public.match_points pt where pt.match_id=sp.match_id and pt.set_number=sp.set_number)
      union select t.player_id,t.match_id,t.team,t.result_team from public.match_player_totals t join season_matches m on m.id=t.match_id
    ), participation as (
      select player_id,match_id,count(distinct result_team) as teams,min(result_team) as sole_team from participation_rows group by player_id,match_id
    ), attendance as (
      select p.player_id,count(*) as matches,count(distinct m.played_date) as days,
        count(*) filter(where p.teams=1 and p.sole_team=m.winner) as wins
      from participation p join season_matches m on m.id=p.match_id group by p.player_id
    ), point_rows as (
      select pt.player_id,count(*) as points from public.match_points pt join season_matches m on m.id=pt.match_id where not pt.is_opponent_error group by pt.player_id
      union all select t.player_id,sum(t.points) from public.match_player_totals t join season_matches m on m.id=t.match_id group by t.player_id
    ), points as (
      select player_id,sum(points) as points from point_rows group by player_id
    ), player_totals as (
      select p.id,p.name,p.display_id,p.category,(p.deleted_at is not null) as removed,coalesce(pt.points,0) as points,coalesce(a.matches,0) as matches,
        coalesce(a.wins,0) as wins,coalesce(a.days,0) as days
      from public.players p left join attendance a on a.player_id=p.id left join points pt on pt.player_id=p.id
      where p.group_id=p_group_id and (p.deleted_at is null or coalesce(a.matches,0)>0)
    ), page_matches as (
      select * from season_matches order by played_at desc,id desc limit 25 offset ((p_page-1)*25)
    )
    select jsonb_build_object(
      'group',public.public_group_info(v_group.id::text)||jsonb_build_object('time_zone',v_group.time_zone),
      'catalog',catalog,'page',p_page,'page_size',25,
      'match_count',(select count(*) from season_matches),
      'point_count',(select coalesce(sum(s.score_a+s.score_b),0) from public.match_sets s join season_matches m on m.id=s.match_id),
      'unattributed_matches',(select count(*) from season_matches where not player_totals_recorded),
      'attendance_day_count',(select count(distinct m.played_date) from season_matches m where exists(select 1 from participation p where p.match_id=m.id)),
      'participant_count',(select count(*) from player_totals where matches>0),
      'fallback_dates',(select count(*) from season_matches where started_at is null and entry_mode='events'),
      'players',coalesce((select jsonb_agg(to_jsonb(p) order by p.points desc,p.wins desc,p.name,p.id) from player_totals p),'[]'::jsonb),
      'matches',coalesce((select jsonb_agg(jsonb_build_object(
        'id',m.id,'player_totals_recorded',m.player_totals_recorded,'entry_mode',m.entry_mode,'rules',m.rules,'winner',m.winner,'decided_at',m.decided_at,'played_on',m.played_on,'started_at',m.started_at,'closed_at',m.closed_at,'played_date',m.played_date,'version',m.version,
        'team_a_name',coalesce(m.snapshot->>'team_a_name','Team 1'),
        'team_b_name',coalesce(m.snapshot->>'team_b_name','Team 2'),
        'sets_a',m.sets_a,'sets_b',m.sets_b,
        'sets',(select coalesce(jsonb_agg(jsonb_build_object('number',s.set_number,'score_a',s.score_a,'score_b',s.score_b) order by s.set_number),'[]'::jsonb)
          from public.match_sets s where s.match_id=m.id)
      ) order by m.played_at desc,m.id desc) from page_matches m),'[]'::jsonb)
    )
  ));
end;
$$;

create function public.public_player_season_profile(p_group_id uuid,p_player_ref text,p_season_id text default null,p_page integer default 1,p_page_size integer default 5) returns jsonb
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
  stats:=coalesce(stats,jsonb_build_object('points',0,'matches',0,'wins',0,'days',0));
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
    'player',jsonb_build_object('id',person.id,'display_id',person.display_id,'name',person.name,'category',person.category,'sex',person.sex,'preferred_positions',person.preferred_positions,'removed',person.deleted_at is not null),
    'statistics',jsonb_build_object('points',stats->'points','matches',stats->'matches','wins',stats->'wins','days',stats->'days','attendance_day_count',summary->'attendance_day_count'),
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

create function public.list_group_season_matches(p_group_id uuid,p_season_id text default null,p_query text default '',p_page integer default 1,p_page_size integer default 5) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare g public.groups; catalog jsonb;
begin
  if not private.is_group_admin(p_group_id) then raise exception 'Only group administrators can manage matches.' using errcode='42501'; end if;
  if p_page is null or p_page not between 1 and 100000 or p_page_size is null or p_page_size not in (5,10,25) or char_length(coalesce(p_query,''))>120 then raise exception 'Invalid search or match page.' using errcode='22023'; end if;
  select * into strict g from public.groups where id = p_group_id;
  catalog := private.resolve_group_season(g.id, p_season_id, true);
  return private.with_draw_results((with filtered as (
    select m.*, d.id as day_id, d.play_date as day_date
    from private.matches_in_season(g.id, catalog->'selection'->>'id') m
    left join private.day_receipts r on r.id = m.id left join private.game_days d on d.id = r.day_id
    where (coalesce(btrim(p_query),'')='' or position(private.normalize_player_name(p_query) in private.normalize_player_name(concat_ws(' ',m.played_date::text,d.play_date::text,m.snapshot->>'team_a_name',m.snapshot->>'team_b_name')))>0
        or exists(select 1 from public.set_players sp where sp.match_id=m.id and position(private.normalize_player_name(p_query) in private.normalize_player_name(sp.player_name))>0) or exists(select 1 from public.match_player_totals t where t.match_id=m.id and position(private.normalize_player_name(p_query) in private.normalize_player_name(t.player_name))>0))
  ), totals as (
    select count(*) as total,greatest(1,least(p_page,greatest(1,ceil(count(*)::numeric/p_page_size)::int))) as page from filtered
  ), page_matches as (
    select * from filtered order by played_at desc,id desc limit p_page_size offset (select (page-1)*p_page_size from totals)
  ) select jsonb_build_object('group',to_jsonb(g),'catalog',catalog,'page',(select page from totals),'page_size',p_page_size,'total',(select total from totals),
    'matches',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'entry_mode',m.entry_mode,'player_totals_recorded',m.player_totals_recorded,'rules',m.rules,'winner',m.winner,'decided_at',m.decided_at,'played_on',m.played_on,'version',m.version,'started_at',m.started_at,'closed_at',m.closed_at,'day_id',m.day_id,'day_date',m.day_date,
      'team_a_name',m.snapshot->>'team_a_name','team_b_name',m.snapshot->>'team_b_name','sets_a',m.sets_a,'sets_b',m.sets_b,
      'sets',(select coalesce(jsonb_agg(jsonb_build_object('number',s.set_number,'score_a',s.score_a,'score_b',s.score_b) order by s.set_number),'[]'::jsonb) from public.match_sets s where s.match_id=m.id)
    ) order by m.played_at desc,m.id desc) from page_matches m),'[]'::jsonb))));
end;
$$;

revoke all on function private.resolve_group_season(uuid, text, boolean), private.matches_in_season(uuid, text)
  from public, anon, authenticated;
revoke all on function public.public_group_season_summary(uuid, text, integer, boolean),
  public.public_player_season_profile(uuid, text, text, integer, integer),
  public.list_group_season_matches(uuid, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_group_season_matches(uuid, text, text, integer, integer) to authenticated;
grant execute on function public.public_group_season_summary(uuid, text, integer, boolean),
  public.public_player_season_profile(uuid, text, text, integer, integer) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
