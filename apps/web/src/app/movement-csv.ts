import { EXPENSE_CATEGORIES } from './expense-categories';
import type { CategoryKind } from './category-catalog';

type MovementRow = {
  fecha: string; tipo: string; ajuste_saldo?: true; descripcion: string; moneda: string; importe: string;
  origen: string | null; destino: string | null; categoria?: string | null; categorias_adicionales?: string[]; anulado?: boolean;
  moneda_destino?: string; importe_destino?: string; nota?: string | null;
};

function cell(value: string | null): string {
  const text = value ?? '';
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function movementCsv(rows: readonly MovementRow[], categoryLabel: (id: string | null, kind: CategoryKind) => string =
  (id, kind) => (kind === 'gasto' ? EXPENSE_CATEGORIES.find(item => item.id === id)?.label : id) ?? 'Sin categoría'): string {
  return '\ufeff' + ['Fecha,Tipo,Descripción,Moneda,Importe,Origen,Destino,Categoría,Moneda recibida,Importe recibido,Nota,Categorías adicionales',
    ...rows.map(row => {
      const category = row.tipo === 'gasto' && !row.ajuste_saldo && row.categoria !== undefined
        ? categoryLabel(row.categoria, 'gasto')
        : row.tipo === 'ingreso' && row.categoria ? categoryLabel(row.categoria, 'ingreso') : '';
      const kind = row.ajuste_saldo ? 'ajuste_saldo' : row.tipo;
      const type = row.anulado ? `${kind} anulado` : kind;
      return [
        row.fecha, type, row.descripcion, row.moneda, row.importe, row.origen, row.destino, category,
        row.moneda_destino ?? null, row.importe_destino ?? null, row.nota ?? null,
        row.categorias_adicionales?.length
          ? JSON.stringify(row.categorias_adicionales.map(id => categoryLabel(id, 'gasto'))) : '',
      ].map(cell).join(',');
    }),
  ].join('\r\n') + '\r\n';
}
