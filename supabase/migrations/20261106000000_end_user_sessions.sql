-- Ends all of someone's sessions, for a two-factor reset. Removing an authenticator
-- through Supabase Auth leaves their sessions working, and Auth's admin API can't end
-- another person's sessions, so this deletes them directly. Their refresh tokens go
-- with them (foreign key, on delete cascade).

-- Stop here if this role can't touch Auth's sessions, instead of failing at the first reset.
do $$
begin
  if not has_table_privilege(current_user, 'auth.sessions', 'DELETE') then
    raise exception 'Role % cannot delete from auth.sessions', current_user;
  end if;
end;
$$;

create function public.end_user_sessions(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_role('admin') then
    raise exception 'Only an admin can do this' using errcode = '42501';
  end if;
  if p_user = auth.uid() then
    raise exception 'You can''t reset your own two-factor. Ask another admin.' using errcode = 'P0001';
  end if;

  delete from auth.sessions where user_id = p_user;
end;
$$;

revoke execute on function public.end_user_sessions(uuid) from public, anon;
grant execute on function public.end_user_sessions(uuid) to authenticated;
