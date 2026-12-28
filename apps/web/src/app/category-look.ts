/** Icon paths (24x24, stroked) and tile colors for the built-in categories. Pairs keep at least 4.5:1. */
type Look = { background: string; ink: string; icon: string };

const looks: Record<string, Look> = {
  alimentos: { background: '#FFE0BF', ink: '#8A3F00', icon: 'M3 5h2l2.4 10h10.2L20 8H6M9 19.5h.01M17 19.5h.01' },
  auto: { background: '#D3E2FF', ink: '#1B3F94', icon: 'M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v2M17 16v2' },
  transporte: { background: '#CFF0F5', ink: '#0B5563', icon: 'M6 4h12v13H6zM6 11h12M8 17v3M16 17v3M9 14h.01M15 14h.01' },
  salud: { background: '#FFD6DC', ink: '#9A1B33', icon: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z' },
  servicios: { background: '#FFEDA8', ink: '#6B4B00', icon: 'M13 3L5 14h6l-1 7 8-11h-6z' },
  ocio: { background: '#E7D8FF', ink: '#5527A0', icon: 'M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4zM14 7v10' },
  vivienda: { background: '#CFF1D8', ink: '#14593A', icon: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z' },
  educacion: { background: '#D8E6F8', ink: '#28487A', icon: 'M12 6c-2-1.5-5-2-8-1.5V18c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V4.5C17 4 14 4.5 12 6zM12 6v13.5' },
  ropa: { background: '#FBD8F1', ink: '#8A1F70', icon: 'M8 4L3 7l2 4 2-1v10h10V10l2 1 2-4-5-3a4 4 0 0 1-8 0z' },
  impuestos: { background: '#E1E2EA', ink: '#44475A', icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6' },
  bancario: { background: '#D2ECE8', ink: '#14544D', icon: 'M3 9l9-5 9 5zM5 9v8M10 9v8M14 9v8M19 9v8M3 20h18' },
  otros: { background: '#E8E2DA', ink: '#564A3E', icon: 'M5 12h.01M12 12h.01M19 12h.01' },
};
const income: Look = { background: '#C9F2D9', ink: '#0F6B45', icon: 'M12 5v13M6 12l6 6 6-6' };
const account: Look = { background: '#D8DEFF', ink: '#2A35A8', icon: 'M4 6h13v3M4 6v12h16V9H4M16 13.5h.01' };

export function categoryLook(kind: 'gasto' | 'ingreso' | 'cuenta', id = '', color: string | null = null): Look {
  if (kind === 'cuenta') return account;
  const base = kind === 'ingreso' ? income : looks[id] ?? { ...looks['otros'], icon: '' };
  // A color chosen in Configuración is only a tint, so the dark ink stays readable on any of them.
  return color ? { ...base, background: `color-mix(in srgb, ${color} 28%, white)`, ink: '#1F2430' } : base;
}
