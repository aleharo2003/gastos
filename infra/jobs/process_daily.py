"""Ejecuta las tareas diarias de Piggo sin depender de los servicios web."""
import argparse
import os
from pathlib import Path

import psycopg

from generate_month import JobsRoleError, generate, verify_jobs_role
from mark_overdue import mark_overdue
from refresh_usd_reference import MarketRefreshError, refresh


DAILY_FUNCTIONS = (
    'public.generar_cuotas_mes()',
    'public.marcar_cuotas_vencidas()',
    'public.guardar_cotizaciones_mercado(jsonb)',
)


class DailyCheckError(RuntimeError):
    pass


def check_permissions(dsn=None):
    if dsn is None:
        dsn = os.environ.get('JOBS_DATABASE_URL', '')
    if not dsn:
        raise DailyCheckError('Falta configurar JOBS_DATABASE_URL.')
    with psycopg.connect(dsn, connect_timeout=10) as connection, connection.cursor() as cursor:
        cursor.execute('SET TRANSACTION READ ONLY')
        cursor.execute("SET LOCAL statement_timeout='15s'")
        verify_jobs_role(cursor)
        cursor.execute("""
            SELECT signature, COALESCE(has_function_privilege(to_regprocedure(signature), 'EXECUTE'), false)
            FROM unnest(%s::text[]) AS functions(signature)
        """, (list(DAILY_FUNCTIONS),))
        missing = [signature for signature, allowed in cursor.fetchall() if not allowed]
    if missing:
        raise DailyCheckError('Funciones ausentes o sin permiso de ejecución para app_jobs: ' + ', '.join(missing))
    return len(DAILY_FUNCTIONS)


def run_tasks(tasks, summary_path=None):
    results = []
    failed = False
    for label, task in tasks:
        try:
            count = task()
            result = f'OK ({count})'
            print(f'{label}: {result}', flush=True)
        except (MarketRefreshError, DailyCheckError, JobsRoleError) as error:
            failed = True
            result = f'Falló. {error}'
            print(f'::error::{label}: {result}', flush=True)
        except Exception:
            failed = True
            # Las excepciones de PostgreSQL y HTTP pueden contener credenciales.
            result = 'Falló'
            print(f'::error::{label}: {result}. Revisá la configuración o reintentá la tarea.', flush=True)
        results.append((label, result))
    if summary_path:
        with Path(summary_path).open('a', encoding='utf-8') as summary:
            summary.write('## Proceso diario de Piggo\n\n')
            summary.writelines(f'- {label}: {result}\n' for label, result in results)
    return int(failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('todo', 'cuotas', 'vencimientos', 'cotizaciones', 'check'))
    args = parser.parse_args()
    if args.mode == 'check':
        return run_tasks([('Verificar permisos del proceso diario', check_permissions)], os.environ.get('GITHUB_STEP_SUMMARY'))
    tasks = {
        'cuotas': ('Generar cuotas del mes', generate),
        'vencimientos': ('Marcar cuotas vencidas', mark_overdue),
        'cotizaciones': ('Actualizar cotizaciones USD', refresh),
    }
    selected = tasks.values() if args.mode == 'todo' else (tasks[args.mode],)
    return run_tasks(selected, os.environ.get('GITHUB_STEP_SUMMARY'))


if __name__ == '__main__':
    raise SystemExit(main())
