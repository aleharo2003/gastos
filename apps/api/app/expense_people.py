"""Personas de un espacio y gastos compartidos, separados por moneda."""
from datetime import date
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import text

from app.accounts import NO_STORE, execute, require_member
from app.expense_classification import DEBT_PAYMENT

router = APIRouter()


class ExpensePersonInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: UUID
    nombre: str = Field(min_length=1, max_length=80)

    @field_validator('nombre')
    @classmethod
    def clean_name(cls, value):
        name = value.strip()
        if not name or name.casefold() == 'general' or any(ord(c) < 32 or ord(c) == 127 for c in name):
            raise ValueError('Elegí un nombre válido distinto de General')
        return name


def require_expense_people(session, space, people):
    if people and session.execute(text("""
        SELECT count(*) FROM public.personas_gastos
        WHERE espacio_id=:space AND id=ANY(CAST(:people AS uuid[]))
    """), {'space': space, 'people': people}).scalar_one() != len(people):
        raise HTTPException(422, 'Una de las personas no pertenece al espacio', headers=NO_STORE)


def list_people(session, user, space, month=None):
    require_member(session, user, space)
    people = session.execute(text("""
        SELECT id, nombre FROM public.personas_gastos WHERE espacio_id=:space
        ORDER BY lower(nombre), id
    """), {'space': space}).mappings()
    result = {'personas': [{'id': str(row['id']), 'nombre': row['nombre']} for row in people]}
    if month is None:
        return result
    start = date.fromisoformat(month + '-01')
    end = date(start.year + (start.month == 12), start.month % 12 + 1, 1)
    rows = session.execute(text(f"""
        SELECT member.id, moneda, sum(
            div(importe*100, GREATEST(cardinality(personas), 1))
            + CASE WHEN member.pos <= mod(importe*100, GREATEST(cardinality(personas), 1)) THEN 1 ELSE 0 END
        ) / 100 AS total
        FROM public.gastos
        LEFT JOIN LATERAL unnest(personas) WITH ORDINALITY AS member(id, pos) ON true
        WHERE espacio_id=:space AND fecha>=:start AND fecha<:end
          AND anulado_en IS NULL AND NOT ajuste_saldo AND NOT {DEBT_PAYMENT}
        GROUP BY member.id, moneda ORDER BY moneda, total DESC, member.id NULLS LAST
    """), {'space': space, 'start': start, 'end': end}).mappings()
    return result | {'mes': month, 'totales': [
        {'persona_id': str(row['id']) if row['id'] else None,
         'moneda': row['moneda'], 'total': format(row['total'], '.2f')}
        for row in rows
    ]}


def save_person(session, user, space, body):
    require_member(session, user, space, write=True)
    session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key,0))"),
                    {'key': f'personas-gastos:{space}'})
    params = {'space': space, **body.model_dump()}
    rows = session.execute(text("""
        SELECT id, nombre FROM public.personas_gastos WHERE espacio_id=:space
    """), params).mappings().all()
    if any(row['id'] != body.id and row['nombre'].casefold() == body.nombre.casefold() for row in rows):
        raise HTTPException(409, 'Ya existe una persona con ese nombre', headers=NO_STORE)
    if len(rows) >= 100 and not any(row['id'] == body.id for row in rows):
        raise HTTPException(409, 'Alcanzaste el límite de personas del espacio', headers=NO_STORE)
    session.execute(text("""
        INSERT INTO public.personas_gastos (espacio_id, id, nombre) VALUES (:space, :id, :nombre)
        ON CONFLICT (espacio_id, id) DO UPDATE SET nombre=excluded.nombre
    """), params)
    return {'id': str(body.id), 'nombre': body.nombre}


@router.get('/spaces/{space}/expense-people')
def get_people(space: UUID, request: Request, response: Response,
               mes: str | None = Query(None, pattern=r'^(19[0-9]{2}|20[0-9]{2})-(0[1-9]|1[0-2])$')):
    return execute(request, response, space, lambda s, u: list_people(s, u, space, mes), repeatable_read=True)


@router.post('/spaces/{space}/expense-people')
def post_person(space: UUID, body: ExpensePersonInput, request: Request, response: Response):
    return execute(request, response, space, lambda s, u: save_person(s, u, space, body))
