"""Descarga diaria del precio vendedor publicado por DolarApi."""
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from http.client import HTTPException
import json
import os
import sys
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import psycopg
from psycopg.types.json import Jsonb

from generate_month import verify_jobs_role

URL = 'https://dolarapi.com/v1/dolares'
TYPES = {'oficial', 'blue', 'bolsa', 'contadoconliqui', 'mayorista', 'cripto', 'tarjeta'}


def normalize(payload):
    if not isinstance(payload, list):
        raise ValueError('Formato de cotizaciones inválido')
    result = {}
    for row in payload:
        if not isinstance(row, dict) or row.get('casa') not in TYPES or row.get('moneda') != 'USD':
            continue
        try:
            value = Decimal(str(row['venta'])).quantize(Decimal('0.0001'))
            updated = datetime.fromisoformat(row['fechaActualizacion'])
            if not Decimal('0') < value < Decimal('100000000') or updated.tzinfo is None or updated > datetime.now(UTC):
                continue
        except (KeyError, TypeError, ValueError, InvalidOperation):
            continue
        previous = result.get(row['casa'])
        if previous is None or updated > datetime.fromisoformat(previous['actualizada_en']):
            result[row['casa']] = {'tipo': row['casa'], 'tasa': str(value), 'actualizada_en': updated.isoformat()}
    if not result:
        raise ValueError('La fuente no devolvió cotizaciones utilizables')
    return list(result.values())


class MarketRefreshError(RuntimeError):
    """Mensaje de diagnóstico construido con valores seguros para el log."""


def download_rates():
    request = Request(URL, headers={'Accept': 'application/json', 'User-Agent': 'Piggo/1.0'})
    for attempt in range(2):
        try:
            with urlopen(request, timeout=12) as reply:
                data = reply.read(65537)
            break
        except HTTPError as error:
            error.close()
            if attempt or not 500 <= error.code < 600:
                raise MarketRefreshError(f'DolarApi respondió HTTP {error.code}.') from None
        except (OSError, HTTPException):
            if attempt:
                raise MarketRefreshError('No se pudo conectar con DolarApi.') from None
        sleep(1)

    if len(data) > 65536:
        raise MarketRefreshError('La respuesta de DolarApi superó el tamaño permitido.')
    try:
        return normalize(json.loads(data, parse_float=Decimal))
    except (ValueError, TypeError):
        raise MarketRefreshError('DolarApi devolvió una respuesta sin cotizaciones utilizables.') from None


def refresh():
    dsn = os.environ.get('JOBS_DATABASE_URL')
    if not dsn:
        raise MarketRefreshError('Falta la conexión de jobs a PostgreSQL.')
    rates = download_rates()
    try:
        with psycopg.connect(dsn, connect_timeout=10) as connection, connection.cursor() as cursor:
            try:
                verify_jobs_role(cursor)
            except RuntimeError:
                raise MarketRefreshError('La conexión no cumple el contrato del rol app_jobs.') from None
            cursor.execute("SET LOCAL statement_timeout='30s'")
            cursor.execute('SELECT public.guardar_cotizaciones_mercado(%s)', (Jsonb(rates),))
    except psycopg.errors.InsufficientPrivilege:
        raise MarketRefreshError('app_jobs no tiene permiso para guardar cotizaciones de mercado.') from None
    except psycopg.errors.UndefinedFunction:
        raise MarketRefreshError('La función para guardar cotizaciones no está disponible en PostgreSQL.') from None
    except psycopg.OperationalError:
        raise MarketRefreshError('PostgreSQL no completó la conexión o la escritura de cotizaciones.') from None
    except psycopg.Error:
        raise MarketRefreshError('PostgreSQL rechazó el guardado de las cotizaciones.') from None
    return len(rates)


if __name__ == '__main__':
    try:
        print(f'OK: cotizaciones validadas={refresh()}')
    except MarketRefreshError as error:
        print(f'ERROR: {error}', file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('ERROR: fallo inesperado al actualizar las cotizaciones.', file=sys.stderr)
        sys.exit(1)
