# Contrato de sesión del BFF para Angular

Los DTO y endpoints de `AuthController` son la fuente para los tipos públicos
de sesión. El generador se ejecuta de forma local sin escuchar conexiones ni cargar
secretos, y no publica Swagger en Piggo.

| Operación | Respuesta consumida |
| --- | --- |
| `GET /api/me` | 200, identidad validada |
| `POST /api/personal-space` | 201, identidad, ID y nombre del espacio personal |

Angular importa los tipos de `apps/web/src/app/generated/bff-public.ts`. Las
validaciones de identidad y manejo de errores en ambos lados se mantienen;
el código generado solo define tipos. El resto de la API pública del BFF no
está incluido en este primer contrato.

Desde la raíz, con la versión de Node de `.nvmrc`:

```bash
npm --prefix apps/bff ci
npm --prefix infra/openapi ci
npm --prefix apps/bff run build
npm --prefix apps/bff run contract:public:generate
```

Versioná el archivo generado junto con los cambios de contrato. CI ejecuta
`npm --prefix apps/bff run contract:public:check` después de compilar el BFF.
Ese control no modifica el archivo: si no coincide con los DTO y endpoints
actuales, falla y pide regenerarlo.
