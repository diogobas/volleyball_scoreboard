begin;

-- Keep shareable codes out of game day projections and audit snapshots.
create table private.game_day_codes (
  day_id uuid primary key references private.game_days(id) on delete cascade,
  code text not null
);
alter table private.game_day_codes enable row level security;
revoke all on private.game_day_codes from public,anon,authenticated;

create or replace function public.create_game_day(p_group_id uuid,p_date date,p_lineup jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d private.game_days; code text := private.new_day_code();
begin
  perform 1 from public.groups where id=p_group_id for update;
  if not private.is_group_admin(p_group_id) then raise exception 'Only group administrators can manage game days.' using errcode='42501'; end if;
  if p_date is null or not isfinite(p_date) then raise exception 'Choose a valid date.'; end if;
  perform private.check_day_lineup(p_group_id,p_lineup);
  insert into private.game_days(group_id,play_date,lineup_version,code_hash) values(p_group_id,p_date,1,sha256(convert_to(private.normalize_day_code(code),'UTF8'))) returning * into d;
  insert into private.game_day_codes(day_id,code) values(d.id,code);
  insert into private.day_lineups values(d.id,1,p_lineup,now());
  insert into private.day_audit(day_id,version,author_id,reason,previous_state,new_state) values(d.id,1,auth.uid(),'Created game day','{}',to_jsonb(d)-'code_hash');
  return jsonb_build_object('day',to_jsonb(d)-'code_hash','code',code);
end;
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
    'lineup',(select lineup from private.day_lineups where day_id=d.id and version=d.lineup_version),
    'lineups',(select coalesce(jsonb_agg(to_jsonb(l) order by version),'[]'::jsonb) from private.day_lineups l where day_id=d.id),
    'receipts',(select coalesce(jsonb_agg(to_jsonb(r) order by received_at,id),'[]'::jsonb) from private.day_receipts r where day_id=d.id),
    'history',(select coalesce(jsonb_agg(to_jsonb(a) order by version desc),'[]'::jsonb) from private.day_audit a where day_id=d.id));
end;
$$;

create or replace function public.change_game_day(p_day_id uuid,p_expected_version integer,p_action text,p_lineup jsonb,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d private.game_days; previous jsonb; code text;
begin
  -- Group lock order matches review, old ingestion and corrections.
  perform 1 from public.groups where id=(select group_id from private.game_days where id=p_day_id) for update;
  select * into d from private.game_days where id=p_day_id for update;
  if not found or not private.is_group_admin(d.group_id) then raise exception 'Only group administrators can manage game days.' using errcode='42501'; end if;
  if p_expected_version is distinct from d.version then raise exception 'Day changed. Refresh before trying again.' using errcode='40001'; end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then raise exception 'Provide a reason with 1–500 characters.'; end if;
  previous := to_jsonb(d)-'code_hash';
  if p_action='lineup' then
    if d.state<>'open' then raise exception 'Reopen the day before changing its lineup.'; end if;
    perform private.check_day_lineup(d.group_id,p_lineup);
    d.lineup_version := d.lineup_version+1;
    insert into private.day_lineups values(d.id,d.lineup_version,p_lineup,now());
  elsif p_action in ('rotate_code','replace_legacy_code') then
    if p_action='replace_legacy_code' and
      (d.code_hash is null or exists(select 1 from private.game_day_codes where day_id=d.id)) then
      raise exception 'This day has no legacy code to replace.' using errcode='22023';
    end if;
    code := private.new_day_code();
    d.code_hash := sha256(convert_to(private.normalize_day_code(code),'UTF8'));
    insert into private.game_day_codes(day_id,code) values(d.id,code)
      on conflict(day_id) do update set code=excluded.code;
  elsif p_action='revoke_code' then
    d.code_hash := null;
    delete from private.game_day_codes where day_id=d.id;
  elsif p_action='reopen' then
    if d.state<>'closed' then raise exception 'Day is already open.'; end if;
    d.state := 'open';
  elsif p_action='close' then
    if d.state<>'open' then raise exception 'Day is already closed.'; end if;
    d.state := 'closed'; d.published_at := now();
  else raise exception 'Unknown day action.'; end if;
  d.version := d.version+1;
  update private.game_days set state=d.state,version=d.version,lineup_version=d.lineup_version,code_hash=d.code_hash,published_at=d.published_at where id=d.id;
  insert into private.day_audit(day_id,version,author_id,reason,previous_state,new_state)
    values(d.id,d.version,auth.uid(),btrim(p_reason),previous,(to_jsonb(d)-'code_hash')||jsonb_build_object('action',p_action));
  return jsonb_build_object('day',to_jsonb(d)-'code_hash','code',code);
end;
$$;

commit;
