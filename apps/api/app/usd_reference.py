"""Cotización manual de referencia para la valuación de cada espacio."""
from datetime import date, datetime
from decimal import Decimal
import re
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, ConfigDict, field_validator
from sqlalchemy import text

from app.accounts import execute, require_member

router = APIRouter()
RATE = re.compile(r'(?:0|[1-9][0-9]{0,7})(?:\.[0-9]{1,4})?')


MarketType = Literal['oficial', 'blue', 'bolsa', 'contadoconliqui', 'mayorista', 'cripto', 'tarjeta']


class MarketPreference(BaseModel):
    model_config = ConfigDict(extra='forbid')
    tipo: MarketType


class ManualRate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    fecha: date
    tasa: Decimal

    @field_validator('fecha', mode='before')
    @classmethod
    def iso_date(cls, value):
        if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
            raise ValueError('Fecha inválida')
        return value

    @field_validator('tasa', mode='before')
    @classmethod
    def positive_rate(cls, value):
        if not isinstance(value, str) or not RATE.fullmatch(value) or Decimal(value) <= 0:
            raise ValueError('Usá una cotización positiva con hasta cuatro decimales')
        return Decimal(value)


def local_today():
    return datetime.now(ZoneInfo('America/Argentina/Buenos_Aires')).date()


def reference_quote(session, space, day):
    return session.execute(text("""
        SELECT fecha, tasa, prioridad = 1 AS manual, registrada_en FROM (
            SELECT fecha,tasa,1 AS prioridad,registrada_en FROM public.cotizaciones_manuales
            WHERE espacio_id=:space AND fecha<=:day
            UNION ALL
            SELECT fecha,tasa,0 AS prioridad,NULL AS registrada_en FROM public.cotizaciones_mercado
            WHERE fecha<=:day AND tipo=COALESCE(
                (SELECT tipo FROM public.preferencias_cotizacion WHERE espacio_id=:space), 'oficial')
        ) AS opciones ORDER BY fecha DESC, prioridad DESC LIMIT 1
    """), {'space': space, 'day': day}).mappings().one_or_none()


def public_rate(row):
    return {'fecha': row['fecha'].isoformat(), 'tasa': format(row['tasa'], '.4f')} if row else None


def effective_rate(session, space, day):
    return {'cotizacion': public_rate(reference_quote(session, space, day))}


def last_sale_rate(session, space, day):
    return session.execute(text("""
        SELECT fecha, tasa, registrada_en FROM public.ventas_usd
        WHERE espacio_id=:space AND tipo='venta' AND anulado_en IS NULL AND fecha<=:day AND tasa>0
        ORDER BY fecha DESC, registrada_en DESC NULLS LAST, id DESC LIMIT 1
    """), {'space': space, 'day': day}).mappings().one_or_none()


def display_reference(session, space, day):
    quote = reference_quote(session, space, day)
    result = {'cotizacion': public_rate(quote)}
    sale = last_sale_rate(session, space, day)
    if sale is None:
        return result
    if quote and quote['manual']:
        if quote['fecha'] > sale['fecha']:
            return result
        if quote['fecha'] == sale['fecha'] and (
            sale['registrada_en'] is None
            or (quote['registrada_en'] is not None and quote['registrada_en'] >= sale['registrada_en'])
        ):
            return result
    if quote and quote['fecha'] == day and sale['fecha'] < day:
        return result
    result['ultima_venta'] = public_rate(sale)
    return result


def read_rate(session, user, space, day, *, include_last_sale=False):
    require_member(session, user, space)
    return display_reference(session, space, day) if include_last_sale else effective_rate(session, space, day)


def save_rate(session, user, space, body, day, *, include_last_sale=False):
    require_member(session, user, space, write=True)
    session.execute(text("""
        INSERT INTO public.cotizaciones_manuales (espacio_id, fecha, tasa, registrada_en)
        VALUES (:space, :fecha, :tasa, clock_timestamp())
        ON CONFLICT (espacio_id, fecha) DO UPDATE SET tasa=excluded.tasa, registrada_en=clock_timestamp()
    """), {'space': space, **body.model_dump()})
    return display_reference(session, space, day) if include_last_sale else effective_rate(session, space, day)


@router.get('/spaces/{space}/usd-reference')
def get_reference(space: UUID, request: Request, response: Response, fecha: date | None = None):
    # El BFF anterior sigue validando un objeto de una sola propiedad durante el despliegue.
    include_last_sale = request.headers.get('x-piggo-quote-options') == 'last-sale'
    return execute(request, response, space, lambda session, user: read_rate(
        session, user, space, fecha or local_today(), include_last_sale=include_last_sale,
    ))


@router.post('/spaces/{space}/usd-reference')
def post_reference(space: UUID, body: ManualRate, request: Request, response: Response):
    include_last_sale = request.headers.get('x-piggo-quote-options') == 'last-sale'
    return execute(request, response, space, lambda session, user: save_rate(
        session, user, space, body, local_today(), include_last_sale=include_last_sale,
    ))

def market_type(session, user, space):
    require_member(session, user, space)
    value = session.execute(text('SELECT tipo FROM public.preferencias_cotizacion WHERE espacio_id=:s'),
                            {'s': space}).scalar_one_or_none()
    return {'tipo': value or 'oficial'}


def save_market_type(session, user, space, body):
    require_member(session, user, space, write=True)
    session.execute(text("""
        INSERT INTO public.preferencias_cotizacion (espacio_id,tipo) VALUES (:s,:tipo)
        ON CONFLICT (espacio_id) DO UPDATE SET tipo=excluded.tipo
    """), {'s': space, 'tipo': body.tipo})
    return {'tipo': body.tipo}


@router.get('/spaces/{space}/usd-reference/settings')
def get_market_type(space: UUID, request: Request, response: Response):
    return execute(request, response, space, lambda session, user: market_type(session, user, space))


@router.post('/spaces/{space}/usd-reference/settings')
def post_market_type(space: UUID, body: MarketPreference, request: Request, response: Response):
    return execute(request, response, space, lambda session, user: save_market_type(session, user, space, body))
