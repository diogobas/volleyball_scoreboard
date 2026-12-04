begin;

create function public.rename_group(p_group_id uuid, p_name text, p_expected_name text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  current_group public.groups;
  clean_name text := btrim(regexp_replace(p_name, '\s+', ' ', 'g'));
begin
  if not private.is_group_admin(p_group_id) then
    raise exception 'Only group administrators can rename this group.' using errcode = '42501';
  end if;
  if clean_name is null or char_length(clean_name) not between 1 and 80 then
    raise exception 'Enter a group name with 1–80 characters.' using errcode = '22023';
  end if;

  select * into strict current_group from public.groups where id = p_group_id for update;
  if current_group.name = clean_name then
    return to_jsonb(current_group);
  end if;
  if current_group.name is distinct from p_expected_name then
    raise exception 'The group name changed. Refresh your groups before trying again.' using errcode = '40001';
  end if;

  update public.groups set name = clean_name where id = p_group_id returning * into current_group;
  return to_jsonb(current_group);
end;
$$;

revoke all on function public.rename_group(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rename_group(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
