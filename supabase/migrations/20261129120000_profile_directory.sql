-- F02C: all-user profile directory.
-- Lists every completed profile (including ones with sharing off) to signed-in users who have a profile.
-- Returns only id, display name, handle, and whether a comparison can be started; never email,
-- auth data, or preferences. Raw table access stays owner-only.
--
-- Request: { limit?: 1-50 (default 24), query?: string (<=80, matches name or handle), after?: { name, id } }
-- Order: lower(display_name), id, so tied names are paged without gaps or duplicates.
create index if not exists music_profiles_directory_idx on public.music_profiles (lower(display_name) collate "C", id);

create function public.list_platform_profiles(p_request jsonb) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me uuid; size integer := 24; search text := null; after_name text := null; after_id uuid := null;
  records jsonb; next_cursor jsonb := null;
begin
  if auth.uid() is null then return private.fail('UNAUTHENTICATED','Please sign in.'); end if;
  if p_request is null or jsonb_typeof(p_request) is distinct from 'object'
    or not private.valid_keys(p_request, array['limit','query','after']) then
    return private.fail('VALIDATION_FAILED','Invalid directory request.');
  end if;
  if p_request ? 'limit' then
    if jsonb_typeof(p_request->'limit') is distinct from 'number' or (p_request->>'limit') !~ '^[0-9]{1,2}$' then
      return private.fail('VALIDATION_FAILED','Invalid page size.');
    end if;
    size := (p_request->>'limit')::int;
  end if;
  if size not between 1 and 50 then return private.fail('VALIDATION_FAILED','Page size must be 1–50.'); end if;
  if p_request ? 'query' then
    if jsonb_typeof(p_request->'query') is distinct from 'string' or char_length(p_request->>'query') > 80 then
      return private.fail('VALIDATION_FAILED','Search text must be at most 80 characters.');
    end if;
    search := nullif(lower(btrim(p_request->>'query')), '');
  end if;
  if p_request ? 'after' then
    if jsonb_typeof(p_request->'after') is distinct from 'object'
      or not private.valid_keys(p_request->'after', array['name','id'])
      or jsonb_typeof(p_request->'after'->'name') is distinct from 'string'
      or not private.is_uuid(p_request->'after'->>'id') then
      return private.fail('VALIDATION_FAILED','Invalid directory cursor.');
    end if;
    after_name := p_request->'after'->>'name';
    after_id := (p_request->'after'->>'id')::uuid;
  end if;

  select id into me from public.music_profiles where owner_id = auth.uid();
  if not found then return private.fail('PROFILE_NOT_READY','Create your profile first.'); end if;

  select coalesce(jsonb_agg(x.row order by x.sort_name collate "C", x.id), '[]') into records from (
    select lower(p.display_name) sort_name, p.id, jsonb_build_object(
      'id', p.id, 'displayName', p.display_name, 'handle', p.handle,
      'isYou', p.id = me,
      'available', p.id <> me and p.comparison_enabled
        and exists (select 1 from public.music_preferences m where m.profile_id = p.id),
      'sortName', lower(p.display_name)) row
    from public.music_profiles p
    where (search is null
        or strpos(lower(p.display_name), search) > 0
        or strpos(p.handle, search) > 0)
      and (after_id is null
        or (lower(p.display_name) collate "C", p.id) > (after_name collate "C", after_id))
    order by lower(p.display_name) collate "C", p.id
    limit size + 1
  ) x;

  if jsonb_array_length(records) > size then
    next_cursor := jsonb_build_object('name', records->(size-1)->>'sortName', 'id', records->(size-1)->>'id');
    records := records - size;
  end if;
  -- sortName is only needed for the cursor; strip it from the public items.
  select coalesce(jsonb_agg(t.item - 'sortName' order by t.position), '[]') into records
  from jsonb_array_elements(records) with ordinality as t(item, position);

  return private.ok(jsonb_build_object('items', records, 'nextCursor', next_cursor));
end $$;

revoke all on function public.list_platform_profiles(jsonb) from public, anon;
grant execute on function public.list_platform_profiles(jsonb) to authenticated;
