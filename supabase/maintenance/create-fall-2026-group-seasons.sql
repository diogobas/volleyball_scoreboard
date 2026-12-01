-- Creates one editable Fall 2026 season for each verified group.
begin;

do $$
declare
  season_start constant date := date '2026-09-01';
  season_end constant date := date '2026-11-30';
  target record;
  target_season_id uuid;
  found_matches uuid[];
begin
  for target in
    select * from (values
    ('653c2c8d-9903-4410-b109-c66320f7300c'::uuid, 'G-1', array[
      '0fa52fcf-8eb4-4f88-916a-8a2cdccb0b19',
      '11af30b9-0aec-4cbe-a19f-a56d37733bb0',
      '573bcd60-4170-4b5b-bf47-70530391b1cf',
      '70857935-980b-446e-bdca-dad5f9929136',
      '79b94e58-9e2d-44d2-a59d-94495bc8a92a',
      '8deb93c2-b213-4a36-9026-e56117c03113'
    ]::uuid[]),
    ('7e0d6e12-cd49-405f-b198-8e860c7f1cc1'::uuid, 'G-2', array[
      '0b14cada-2eb5-4927-b37c-8e4d25222143',
      '21f40755-c542-4d3d-a778-ac037d3b65af',
      '43966904-6984-4d87-95fa-c1aec2106506',
      '96e1b3fa-1a52-48c0-aeff-45ba4d9b64d1',
      'd75af680-1dba-4ad1-a8a3-22170951ca11',
      'f60950e0-cbbd-4b85-a225-6ef1da815068'
    ]::uuid[])
    ) as targets(group_id, group_ref, match_ids)
    order by group_id
  loop
    perform 1 from public.groups
    where id = target.group_id and display_id = target.group_ref for update;
    if not found then
      raise exception 'Could not verify group %.', target.group_ref;
    end if;

    select id into target_season_id from private.group_seasons
    where group_id = target.group_id and name = 'Fall 2026'
      and starts_on = season_start and ends_on = season_end;

    select array_agg(m.id order by m.id) into found_matches
    from private.published_match_seasons m
    where m.group_id = target.group_id and m.played_date between season_start and season_end
      and m.season_id = coalesce(target_season_id::text, 'legacy:2026:fall');
    if found_matches is distinct from target.match_ids then
      raise exception 'The verified set of published matches changed for %. Review the season before running this script.', target.group_ref;
    end if;

    if target_season_id is null then
      if exists (
        select 1 from private.group_seasons
        where group_id = target.group_id and starts_on <= season_end
          and (ends_on is null or ends_on >= season_start)
      ) then
        raise exception 'An existing season needs review in % before creating Fall 2026.', target.group_ref;
      end if;

      insert into private.group_seasons (group_id, name, starts_on, ends_on)
      values (target.group_id, 'Fall 2026', season_start, season_end)
      returning id into target_season_id;
    end if;

    select array_agg(m.id order by m.id) into found_matches
    from private.published_match_seasons m
    where m.group_id = target.group_id and m.season_id = target_season_id::text;
    if found_matches is distinct from target.match_ids then
      raise exception 'The new season did not retain the verified matches for %.', target.group_ref;
    end if;
  end loop;
end;
$$;

commit;

select g.display_id as group_ref, s.id as season_id, s.name, s.starts_on, s.ends_on,
  count(m.id) as published_matches
from private.group_seasons s
join public.groups g on g.id = s.group_id
left join private.published_match_seasons m on m.group_id = s.group_id and m.season_id = s.id::text
where s.name = 'Fall 2026' and s.starts_on = date '2026-09-01' and s.ends_on = date '2026-11-30'
  and s.group_id in ('653c2c8d-9903-4410-b109-c66320f7300c', '7e0d6e12-cd49-405f-b198-8e860c7f1cc1')
group by g.display_id, s.id
order by g.display_id;
