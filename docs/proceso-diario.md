# Proceso diario de Piggo en test

GitHub Actions ejecuta el proceso desde `main`, con el entorno `test`.
Las tareas se conectan a PostgreSQL con `JOBS_DATABASE_URL`. La actualización
de cotizaciones también consulta DolarApi.

- A las 01:29 de Buenos Aires genera las cuotas del mes que faltan, marca las
  cuotas vencidas y actualiza las cotizaciones.
- A las 19:42 repite las tres tareas. Si faltó la ejecución de madrugada,
  genera las cuotas pendientes del mes y actualiza sus vencimientos.
- En **Actions → Proceso diario de Piggo → Run workflow**, se pueden ejecutar
  todas las tareas o elegir una por separado. El modo manual `check`
  verifica el rol y los permisos de ejecución de las tres funciones en
  una transacción de solo lectura. El resultado queda en el resumen de
  GitHub Actions.

Si una tarea falla, se ejecutan las restantes y el resultado general queda
en rojo. El resumen identifica cada tarea fallida. Se puede reintentar la
ejecución completa o la tarea afectada. Los reintentos conservan las cuotas
ya generadas y la fecha de vencimiento registrada.

El job **Alerta operativa** puede avisar también si el trabajo diario falla
durante su preparación. El envío corre en un job separado con la biblioteca
estándar de Python.

Para recibir un correo de fallo en el entorno `test`, configurá los secretos
`PIGGO_DAILY_ALERT_EMAIL` y `RESEND_API_KEY`, más la variable
`PIGGO_DAILY_FROM_EMAIL` con un remitente verificado. El correo incluye el
enlace a la ejecución. GitHub también puede avisar de fallos según las
[preferencias de notificación de Actions](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs).

Después de configurar el destinatario, elegí `probar-alerta` en **Run workflow**.
Envía un correo identificado como prueba al mismo destinatario sin ejecutar
cuotas, vencimientos ni cotizaciones. Si falta configurar el canal o el
proveedor no acepta el mensaje, la ejecución falla. Para completar la
verificación, comprobá la llegada del mensaje y abrí el enlace a la corrida.

El [piloto de recordatorios por correo](piloto-correo.md) se sigue ejecutando
manualmente con una sesión válida de la cuenta de prueba.
