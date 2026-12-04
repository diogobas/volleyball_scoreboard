begin;

do $$
declare
  group_id constant uuid := '7e0d6e12-cd49-405f-b198-8e860c7f1cc1';
  old_name constant text := 'Friday Volleyball Mixed - 6:15PM -7:15PM';
  new_name constant text := 'Friday Volleyball Mixed - 6:15PM -8:15PM';
  current_name text;
begin
  select name into current_name from public.groups where id = group_id and display_id = 'G-2' for update;
  if not found then
    raise exception 'Expected production group G-2 was not found.';
  end if;
  if current_name = new_name then return; end if;
  if current_name is distinct from old_name then
    raise exception 'G-2 now has a different name. Review the group before renaming it.';
  end if;
  update public.groups set name = new_name where id = group_id;
end;
$$;

select display_id, name from public.groups where id = '7e0d6e12-cd49-405f-b198-8e860c7f1cc1';
commit;
