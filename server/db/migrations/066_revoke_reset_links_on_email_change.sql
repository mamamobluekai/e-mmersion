BEGIN;

CREATE OR REPLACE FUNCTION public.revoke_password_links_on_email_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.password_reset_tokens WHERE user_id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS revoke_password_links_on_email_change ON public.users;
CREATE TRIGGER revoke_password_links_on_email_change
AFTER UPDATE OF email ON public.users
FOR EACH ROW
WHEN (OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION public.revoke_password_links_on_email_change();

COMMIT;
