# Contrato de FastAPI para el BFF

Los tipos TypeScript de `apps/bff/src/generated/fastapi.ts` se generan desde
`app.openapi()`, sin iniciar servidores ni conectarse a PostgreSQL. El BFF ya usa
el contrato de la respuesta de FastAPI en `GET /api/hello`. Los tipos no
reemplazan las validaciones de JSON en tiempo de ejecución.

Con las versiones de Python y Node fijadas en CI, desde la raíz:

```bash
python -m pip install -r apps/api/requirements.txt
npm --prefix infra/openapi ci
(cd apps/api && python -m scripts.check_openapi --update)
npm --prefix apps/bff run contract:generate
```

Versioná la huella y los tipos regenerados cuando cambien. Para verificar sin
modificarlos, usá `python -m scripts.check_openapi` desde `apps/api` y
`npm --prefix apps/bff run contract:check` desde la raíz. Si Python está en un
entorno virtual no activado, pasá su ruta absoluta con la variable `PYTHON`.

La huella comprueba todo el documento OpenAPI, incluso cambios que no alteran los
tipos. El segundo control falla cuando los tipos versionados no coinciden con el
contrato actual. No incluye un contrato público de Nest para Angular: las
respuestas transformadas por el BFF no son necesariamente las de FastAPI.
