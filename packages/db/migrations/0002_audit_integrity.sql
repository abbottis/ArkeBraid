CREATE FUNCTION public.reject_activity_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'Activity log is append-only.';
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER activity_log_reject_update_delete
BEFORE UPDATE OR DELETE ON public.activity_log
FOR EACH ROW
EXECUTE FUNCTION public.reject_activity_log_mutation();
--> statement-breakpoint
CREATE TRIGGER activity_log_reject_truncate
BEFORE TRUNCATE ON public.activity_log
FOR EACH STATEMENT
EXECUTE FUNCTION public.reject_activity_log_mutation();
