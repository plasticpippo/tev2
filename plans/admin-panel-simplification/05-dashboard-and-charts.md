# Phase 5 — Dashboard Upgrade + recharts

**Outcome:** The dashboard opens with KPI cards and one-click quick actions; all charts move from hand-rolled SVG to recharts with the same dark slate/amber palette.

## 1. `frontend/components/admin/views/DashboardView.tsx`

Wraps `ManagerDashboard` and adds a header block (props identical to `ManagerDashboard` plus `stockItems` for the low-stock KPI):

```tsx
export const DashboardView: React.FC<DashboardViewProps> = (props) => {
  const { t } = useTranslation('admin');
  return (
    <div className="flex flex-col gap-6 h-full">
      <KpiCards transactions={props.transactions} tabs={props.tabs} stockItems={props.stockItems} settings={props.settings} />
      <QuickActions />
      <div className="flex-grow min-h-0">
        <ManagerDashboard {...props} />
      </div>
    </div>
  );
};
```

### `frontend/components/dashboard/KpiCards.tsx`

Four cards in a responsive grid (reuse the dashboard's existing container-query pattern `@container`, `@sm:grid-cols-2 @md:grid-cols-4`):

| KPI | Computation (all client-side from existing props) |
|---|---|
| Today's sales | reuse `TotalSalesTicker` computation — extract its sum into a shared `utils/sales.ts` helper rather than duplicating |
| Transactions today | count of `transactions` with today's date |
| Open tabs | `tabs.length` |
| Low stock | `stockItems.filter(si => si.quantity <= si.reorderPoint).length` (check exact field names on `StockItem` in `shared/types.ts` at implementation time) |

```tsx
<div className="grid grid-cols-1 @sm:grid-cols-2 @md:grid-cols-4 gap-4">
  <KpiCard label={t('dashboard.kpis.salesToday')} value={formatMoney(salesToday)} accent="amber" />
  <KpiCard label={t('dashboard.kpis.transactionsToday')} value={String(countToday)} accent="green" />
  <KpiCard label={t('dashboard.kpis.openTabs')} value={String(tabs.length)} accent="sky" />
  <KpiCard label={t('dashboard.kpis.lowStock')} value={String(lowStock)} accent={lowStock > 0 ? 'red' : 'green'} />
</div>
```

### `frontend/components/dashboard/QuickActions.tsx` (inside router context, uses `useNavigate`)

```tsx
import { useNavigate } from 'react-router-dom';

export const QuickActions: React.FC = () => {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();
  const actions = [
    { label: t('dashboard.actions.reports'),      to: '/analytics' },
    { label: t('dashboard.actions.newProduct'),   to: '/products?new=1' },
    { label: t('dashboard.actions.newUser'),      to: '/users?new=1' },
    { label: t('dashboard.actions.backup'),       to: '/settings/backup' },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {/* Daily closing stays as the existing DailyClosingButton widget (already on the dashboard) */}
      {actions.map((a) => (
        <button key={a.to} onClick={() => navigate(a.to)}
                className="btn btn-secondary min-h-11 px-4">
          {a.label}
        </button>
      ))}
    </div>
  );
};
```

### `?new=1` auto-open

`ProductManagement` and `UserManagement` read the query param and open their create modal:

```tsx
import { useSearchParams } from 'react-router-dom';

const [searchParams, setSearchParams] = useSearchParams();
useEffect(() => {
  if (searchParams.get('new') === '1') {
    openCreateModal();
    setSearchParams({}, { replace: true });   // clean the URL so refresh doesn't re-open
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
```

## 2. recharts migration (drop-in, same public props)

Rewrite the internals of `analytics/HourlySalesChart.tsx`, `analytics/SalesTrendChart.tsx`, `analytics/ComparisonChart.tsx`, and the trend chart inside `ProfitAnalyticsPanel.tsx` — **keeping each component's public props unchanged** so callers don't change.

```tsx
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
} from 'recharts';

<ResponsiveContainer width="100%" height={300}>
  <BarChart data={hourlyData}>
    <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
    <XAxis dataKey="hour" stroke="#94a3b8" tick={{ fill: '#94a3b8' }} />
    <YAxis stroke="#94a3b8" tick={{ fill: '#94a3b8' }} />
    <Tooltip
      cursor={{ fill: 'rgba(245, 158, 11, 0.08)' }}
      contentStyle={{ background: '#0f172a', border: '1px solid #334155', color: '#f1f5f9' }}
    />
    <Bar dataKey="sales" fill="#f59e0b" radius={[4, 4, 0, 0]} />
  </BarChart>
</ResponsiveContainer>
```

Chart-type mapping (match current visual intent):

| Component | recharts chart |
|---|---|
| `HourlySalesChart` | `BarChart` (amber bars) |
| `SalesTrendChart` | `LineChart` / `AreaChart` (amber line, subtle gradient fill) |
| `ComparisonChart` | `BarChart` with two bars (this period vs previous, amber + slate) |
| `ProfitAnalyticsPanel` trend | `ComposedChart` (revenue bar + margin % line on right axis) |

Dark palette constants (`#0f172a` panel, `#334155` grid, `#94a3b8` axis text, `#f59e0b` accent) live in one `frontend/components/analytics/chartTheme.ts` so all four charts share them.

Because routes are lazy-loaded, the recharts chunk is only fetched when the Analytics view opens — the POS login/grid bundle is unaffected.

## 3. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
```
Build output check: confirm the recharts vendor chunk is split (appears as a separate lazy chunk, not in the entry bundle).
Manual: dashboard KPIs correct vs Transactions page totals; quick actions navigate (product/user modals auto-open once, not on refresh); each chart renders, tooltips styled dark, EN/IT labels intact.
