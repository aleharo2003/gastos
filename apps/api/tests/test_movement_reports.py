from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.movements import router


def test_report_query_validates_and_preserves_primary_categories():
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    path = f'/spaces/{uuid4()}/movements'
    report = [('tipo','gasto'), ('informe_gastos','true'), ('categorias_principales','ocio'),
              ('categorias_principales','salud')]
    with patch('app.movements.list_movements') as list_movements, patch('app.movements.execute') as execute:
        list_movements.return_value = {'items': [], 'totales': [], 'next_cursor': None}
        execute.side_effect = lambda request, response, space, fn: fn(None, None)
        assert client.get(path, params=report).status_code == 200
        filters = list_movements.call_args.args[3]
        assert filters['categorias_principales'] == ['ocio', 'salud']
        assert filters['informe_gastos'] is True
        for invalid in (
            report + [('categoria','ocio')],
            report + [('categorias_principales','ocio')],
            report + [('categorias_principales','inventada')],
            report + [('anulados','true')],
            [('tipo','gasto'), ('categorias_principales','ocio')],
            [('tipo','ingreso'), ('informe_gastos','true')],
        ):
            assert client.get(path, params=invalid).status_code == 422
        assert list_movements.call_count == 1
