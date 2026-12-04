import { HttpException } from '@nestjs/common';
import { boundedJson } from './token-verifier.js';

export async function movementConflict(response: Awaited<ReturnType<typeof fetch>>): Promise<never> {
  const body = await boundedJson(response, 1024).catch(() => null) as {
    detail?: { codigo?: unknown; tasa_referencia?: unknown };
  } | null;
  const code = body?.detail?.codigo;
  if (code === 'cotizacion_atipica') {
    const rate = body?.detail?.tasa_referencia;
    const reference = typeof rate === 'string' && /^\d{1,8}\.\d{4}$/.test(rate) ? { tasa_referencia: rate } : {};
    throw new HttpException({ codigo: code, ...reference }, 409);
  }
  if (code === 'importe_atipico') throw new HttpException({ codigo: code }, 409);
  throw new HttpException('No se pudo completar la operacion', 409);
}

export function validConfirmation(body: { confirmar_atipico?: unknown }) {
  return body.confirmar_atipico === undefined || typeof body.confirmar_atipico === 'boolean';
}
