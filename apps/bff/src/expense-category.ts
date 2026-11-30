export const DEFAULT_EXPENSE_CATEGORIES = ["alimentos", "transporte", "vivienda", "servicios", "salud", "educacion", "ocio", "impuestos", "auto", "bancario", "ropa", "otros"];
const CATEGORY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_MOVEMENT_CATEGORIES = 100;

export function isExpenseCategory(value: unknown): value is string {
  return typeof value === 'string' && (DEFAULT_EXPENSE_CATEGORIES.includes(value) || CATEGORY_UUID.test(value));
}
