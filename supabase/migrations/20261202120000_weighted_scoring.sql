-- Weighted match scoring (weighted-overlap-v2).
-- v1 scored every artist, genre and song in one pool (Jaccard: shared / all distinct items), so a few
-- shared genres barely moved the score next to many unshared artists and songs. v2 scores each type
-- on its own as shared / the shorter list (overlap coefficient), then weights genres 50%, artists 30%
-- and songs 20%. A type only counts when both people saved at least one item of it; the weights of
-- the types that count are rescaled to sum to 1. Saved v1 snapshots keep their original score.

create function private.calculate_weighted_overlap(a jsonb,b jsonb) returns jsonb language sql immutable set search_path='' as $$
  with base as (select private.calculate_overlap(a,b) r),
  weights(type,weight) as (values ('genre',0.5::numeric),('artist',0.3::numeric),('song',0.2::numeric)),
  per_type as (
    select w.type,w.weight,
      (select count(*) from jsonb_array_elements(a) x where x->>'type'=w.type) count_a,
      (select count(*) from jsonb_array_elements(b) x where x->>'type'=w.type) count_b,
      (select count(*) from base,jsonb_array_elements(base.r->'shared') x where x->>'type'=w.type) shared
    from weights w),
  scored as (select *,case when count_a>0 and count_b>0 then shared::numeric/least(count_a,count_b) end type_score from per_type),
  total as (select coalesce(sum(weight*type_score)/nullif(sum(weight) filter (where type_score is not null),0),0) score from scored)
  select base.r||jsonb_build_object(
    'score',round(total.score,6),
    'typeScores',(select jsonb_object_agg(type,jsonb_build_object('weight',weight,'shared',shared,'countA',count_a,'countB',count_b,
      'score',case when type_score is null then null else round(type_score,6) end)) from scored))
  from base,total
$$;
revoke all on function private.calculate_weighted_overlap(jsonb,jsonb) from public,anon,authenticated;

create or replace function public.create_comparison(p_request jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.music_profiles; b public.music_profiles; old public.matches; target uuid; request uuid;
  av jsonb; bv jsonb; result jsonb; match_id uuid:=gen_random_uuid(); moment timestamptz:=clock_timestamp();
begin
  if auth.uid() is null then return private.fail('UNAUTHENTICATED','Please sign in.'); end if;
  if not private.valid_keys(p_request,array['targetProfileId','requestId']) or
    not private.is_uuid(p_request->>'targetProfileId') or not private.is_uuid(p_request->>'requestId') then
    return private.fail('VALIDATION_FAILED','Invalid comparison request.');
  end if;
  target:=(p_request->>'targetProfileId')::uuid; request:=(p_request->>'requestId')::uuid;
  select * into a from public.music_profiles where owner_id=auth.uid();
  if not found then return private.fail('PROFILE_NOT_READY','Create your profile first.'); end if;
  perform 1 from public.music_profiles where id in (a.id,target) order by id for update;
  select * into old from public.matches where profile_a_id=a.id and request_id=request;
  if found then
    if old.profile_b_id<>target then return private.fail('VALIDATION_FAILED','Request ID belongs to another target.'); end if;
    return private.ok(jsonb_build_object('id',old.id,'createdAt',old.created_at));
  end if;
  if a.id=target then return private.fail('SAME_PROFILE','Choose someone other than yourself.'); end if;
  select * into a from public.music_profiles where id=a.id;
  select * into b from public.music_profiles where id=target and comparison_enabled;
  if not found then return private.fail('PROFILE_UNAVAILABLE','That profile is unavailable for comparison.'); end if;
  if not a.comparison_enabled then return private.fail('FORBIDDEN','Enable comparison sharing in Settings first.'); end if;
  select private.preference_values(a.id),private.preference_values(b.id) into av,bv;
  if jsonb_array_length(av)=0 or jsonb_array_length(bv)=0 then
    return private.fail('INSUFFICIENT_PREFERENCES','Both profiles need at least one preference.');
  end if;
  result:=private.calculate_weighted_overlap(av,bv)||jsonb_build_object('id',match_id,'createdAt',moment,'algorithmVersion','weighted-overlap-v2',
    'participantA',jsonb_build_object('profileId',a.id,'displayName',a.display_name,'handle',a.handle,
      'preferenceRevision',a.preference_revision,'preferences',av),
    'participantB',jsonb_build_object('profileId',b.id,'displayName',b.display_name,'handle',b.handle,
      'preferenceRevision',b.preference_revision,'preferences',bv));
  insert into public.matches(id,profile_a_id,profile_b_id,request_id,snapshot,score,created_at)
    values(match_id,a.id,b.id,request,result,(result->>'score')::numeric,moment);
  return private.ok(jsonb_build_object('id',match_id,'createdAt',moment));
end $$;

create or replace function public.list_my_comparisons(p_request jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare profile uuid; size integer:=10; records jsonb; cursor jsonb:=null; before_time timestamptz; before_id uuid;
begin
  if auth.uid() is null then return private.fail('UNAUTHENTICATED','Please sign in.'); end if;
  if not private.valid_keys(p_request,array['limit','before']) then return private.fail('VALIDATION_FAILED','Invalid history request.'); end if;
  if p_request ? 'limit' then
    if jsonb_typeof(p_request->'limit') is distinct from 'number' or (p_request->>'limit') !~ '^[0-9]{1,2}$' then return private.fail('VALIDATION_FAILED','Invalid page size.'); end if;
    size:=(p_request->>'limit')::int;
  end if;
  if size not between 1 and 20 then return private.fail('VALIDATION_FAILED','Page size must be 1–20.'); end if;
  if p_request ? 'before' then
    if not private.valid_keys(p_request->'before',array['createdAt','id']) or not private.is_uuid(p_request->'before'->>'id') then return private.fail('VALIDATION_FAILED','Invalid history cursor.'); end if;
    begin
      before_time:=(p_request->'before'->>'createdAt')::timestamptz;
      before_id:=(p_request->'before'->>'id')::uuid;
      if before_time is null or not isfinite(before_time) then return private.fail('VALIDATION_FAILED','Invalid cursor time.'); end if;
    exception when invalid_datetime_format or datetime_field_overflow then return private.fail('VALIDATION_FAILED','Invalid cursor time.');
    end;
  end if;
  select id into profile from public.music_profiles where owner_id=auth.uid();
  if not found then return private.fail('PROFILE_NOT_READY','Create your profile first.'); end if;
  select coalesce(jsonb_agg(x.row order by x.created_at desc,x.id desc),'[]') into records from (
    select m.created_at,m.id,jsonb_build_object('id',m.id,'createdAt',m.created_at,'score',m.score,
      'algorithmVersion',coalesce(m.snapshot->>'algorithmVersion','jaccard-text-v1'),'otherParticipant',
      jsonb_build_object('displayName',m.snapshot->(case when m.profile_a_id=profile then 'participantB' else 'participantA' end)->>'displayName',
        'handle',m.snapshot->(case when m.profile_a_id=profile then 'participantB' else 'participantA' end)->>'handle')) row
    from public.matches m where profile in (m.profile_a_id,m.profile_b_id)
      and (before_time is null or (m.created_at,m.id)<(before_time,before_id))
    order by m.created_at desc,m.id desc limit size+1
  ) x;
  if jsonb_array_length(records)>size then
    cursor:=jsonb_build_object('createdAt',records->(size-1)->>'createdAt','id',records->(size-1)->>'id');
    records:=records-size;
  end if;
  return private.ok(jsonb_build_object('items',records,'nextCursor',cursor));
end $$;
