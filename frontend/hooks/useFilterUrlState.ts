import { useCallback, useMemo, useState } from 'react';

/**
 * Shared filter-bar state: one flat record of string values, serialized to the
 * URL query (?f.<key>=<value>, JSON-encoded as one param when complex) so
 * filtered views are bookmarkable and survive back/forward. Views keep their
 * existing local state — they just mirror it through set()/values.
 *
 * ponytail: single JSON blob param instead of one param per filter; if we ever
 * need server-side link previews, switch to individual params then.
 */
export function useFilterUrlState<S extends Record<string, any>>(initial: S) {
  const readUrl = (): Partial<S> => {
    try {
      const raw = new URLSearchParams(window.location.search).get('f');
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed ? parsed : {};
    } catch {
      return {};
    }
  };

  const [state, setState] = useState<S>({ ...initial, ...readUrl() });

  const update = useCallback((patch: Partial<S>) => {
    setState((prev) => {
      const next = { ...prev, ...patch };
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(next)) {
        // Skip default/empty values so an untouched bar leaves a clean URL.
        if (initial[k] !== undefined && String(initial[k]) === String(v)) continue;
        if (v === undefined || v === null || v === '') continue;
        clean[k] = String(v);
      }
      const qs = new URLSearchParams(window.location.search);
      if (Object.keys(clean).length === 0) qs.delete('f');
      else qs.set('f', JSON.stringify(clean));
      const url = `${window.location.pathname}${qs.toString() ? '?' + qs.toString() : ''}${window.location.hash}`;
      window.history.replaceState(null, '', url);
      return next;
    });
  }, [initial]);

  const activeCount = useMemo(
    () => Object.entries(state).filter(([k, v]) => {
      if (initial[k] !== undefined && String(initial[k]) === String(v)) return false;
      return v !== undefined && v !== null && v !== '' && v !== 'all';
    }).length,
    [state, initial]
  );

  return { filterState: state, setFilterState: update, activeCount };
}
