"""Clasificación compartida de los movimientos almacenados en gastos."""

DEBT_PAYMENT = """EXISTS (
    SELECT 1 FROM public.pagos_cuota AS payment
    WHERE payment.espacio_id=public.gastos.espacio_id AND payment.id=public.gastos.id
)"""
