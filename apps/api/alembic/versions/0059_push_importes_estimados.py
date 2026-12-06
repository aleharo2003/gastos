"""Identifica si un recordatorio push incluye importes por confirmar."""

from alembic import op

revision = '0059'
down_revision = '0058'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE FUNCTION public.reservar_aviso_push_con_estimados()
        RETURNS TABLE (intento_id uuid, endpoint text, p256dh text, auth text, contiene_estimados boolean)
        LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
            WITH reloj AS (
                SELECT statement_timestamp() AS instante,
                       statement_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires' AS ahora
            ), candidato AS (
                SELECT s.usuario_id, s.espacio_id, s.dispositivo_id, r.instante, r.ahora::date AS hoy,
                       elegibles.contiene_estimados
                FROM public.suscripciones_push s
                JOIN public.preferencias_avisos p USING (usuario_id,espacio_id)
                CROSS JOIN reloj r
                JOIN LATERAL (
                    SELECT bool_or(q.estimado OR q.pendiente_ajuste) AS contiene_estimados
                    FROM public.cuotas q
                    WHERE q.espacio_id=p.espacio_id AND NOT q.no_aplica
                      AND ((p.vencimientos AND q.vencimiento BETWEEN r.ahora::date AND r.ahora::date+p.dias_anticipacion)
                           OR (p.vencidas AND q.vencimiento<r.ahora::date))
                      AND q.importe>COALESCE((
                          SELECT SUM(g.importe) FROM public.pagos_cuota t
                          JOIN public.gastos g ON g.espacio_id=t.espacio_id AND g.id=t.id
                          WHERE t.espacio_id=q.espacio_id AND t.cuota_id=q.id
                      ),0)
                ) elegibles ON elegibles.contiene_estimados IS NOT NULL
                WHERE p.canal='push' AND p.hora_local<=r.ahora::time
                  AND (s.fecha_aviso IS NULL OR s.fecha_aviso<r.ahora::date
                       OR (s.fecha_aviso=r.ahora::date AND s.estado_aviso='reintento'
                           AND s.ultimo_intento <= r.instante - interval '30 minutes'))
                ORDER BY s.fecha_aviso NULLS FIRST, s.ultimo_intento NULLS FIRST, s.dispositivo_id, s.usuario_id, s.espacio_id
                LIMIT 1 FOR UPDATE OF s SKIP LOCKED
            )
            UPDATE public.suscripciones_push s
               SET fecha_aviso=c.hoy, ultimo_intento=c.instante,
                   intento_id=gen_random_uuid(), estado_aviso='reservado'
              FROM candidato c
             WHERE (s.usuario_id,s.espacio_id,s.dispositivo_id)=(c.usuario_id,c.espacio_id,c.dispositivo_id)
            RETURNING s.intento_id,s.endpoint,s.p256dh,s.auth,c.contiene_estimados
        $fn$;
        REVOKE ALL ON FUNCTION public.reservar_aviso_push_con_estimados()
            FROM PUBLIC, anon, authenticated, service_role, app_runtime;
        DO $grant$ BEGIN
            IF EXISTS (SELECT FROM pg_roles WHERE rolname='app_jobs'
                       AND has_function_privilege(oid, 'public.reservar_aviso_push()', 'EXECUTE')) THEN
                GRANT EXECUTE ON FUNCTION public.reservar_aviso_push_con_estimados() TO app_jobs;
            END IF;
        END $grant$;
    """)


def downgrade():
    op.execute('DROP FUNCTION public.reservar_aviso_push_con_estimados()')
