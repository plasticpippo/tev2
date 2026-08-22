import type { TableStatus } from '@shared/types';

// Single source of truth for table status styling, shared by the POS floor
// plan and the admin layout editor so what admins arrange is exactly what
// staff see on the floor.
export const STATUS_COLOR: Record<TableStatus, string> = {
  available: 'bg-emerald-500 border-emerald-600',
  occupied: 'bg-red-500 border-red-600',
  bill_requested: 'bg-amber-400 border-amber-500 text-slate-900',
  reserved: 'bg-sky-500 border-sky-600 border-dashed',
  unavailable: 'bg-slate-500 border-slate-600 opacity-50',
};
