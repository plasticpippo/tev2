/**
 * Shared dark-theme constants for recharts components.
 * Palette matches the app's dark slate + amber Tailwind theme.
 */
export const CHART_THEME = {
  panelBackground: '#0f172a',
  grid: '#334155',
  axisText: '#94a3b8',
  accent: '#f59e0b',       // amber-500
  accentHover: '#fbbf24',  // amber-400
  secondary: '#0284c7',    // sky-600
  positive: '#4ade80',     // green-400
  negative: '#f87171',     // red-400
  tooltipStyle: {
    background: '#0f172a',
    border: '1px solid #334155',
    borderRadius: '8px',
    color: '#f1f5f9',
  } as React.CSSProperties,
};
