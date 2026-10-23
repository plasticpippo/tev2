import React, { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ButtonPosition,
  CategoryLayout,
  TillLayout,
  SharedLayout,
  VariantLayoutPosition
} from '../types/layout.types';
import { GRID_COLUMNS_DESKTOP } from '../hooks/useViewport';

const FAVOURITES_CATEGORY_ID = -1;

function sanitizePositions(positions: ButtonPosition[]): ButtonPosition[] {
  return positions.map(p => ({
    variantId: p.variantId,
    gridColumn: Math.max(1, Math.min(p.gridColumn, GRID_COLUMNS_DESKTOP)),
    gridRow: Math.max(1, p.gridRow),
  }));
}
import {
  getTillLayout,
  saveTillLayout,
  resetTillLayout,
  getSharedLayouts,
  createSharedLayout,
  loadSharedLayoutToTill
} from '../../services/layoutService';
import { sanitizeName, SanitizationError } from '../../utils/sanitization';
import { useToast } from '../../contexts/ToastContext';
import { findFirstFreeCell } from '../components/layout/ProductGridLayout';
import { DirtyStateManager } from '../utils/DirtyStateManager';

interface LayoutContextValue {
  // State
  isEditMode: boolean;
  currentCategoryId: number | 'favourites' | 'all';
  currentTillLayout: TillLayout;
  isDirty: boolean;
  isSaving: boolean;
  isLoading: boolean;

  // Actions
  enterEditMode: () => void;
  exitEditMode: () => void;
  setCurrentCategory: (categoryId: number | 'favourites' | 'all') => void;
  updateButtonPosition: (variantId: number, gridColumn: number, gridRow: number) => void;
  saveLayout: () => Promise<void>;
  resetLayout: () => Promise<void>;
  discardChanges: () => void;
  loadLayoutForCategory: (categoryId: number) => Promise<void>;
  ensureCategoryLayouts: (categoryIds: number[]) => Promise<void>;

  // Shared layouts
  sharedLayouts: SharedLayout[];
  refreshSharedLayouts: (categoryId?: number) => Promise<void>;
  saveAsSharedLayout: (name: string) => Promise<void>;
  loadSharedLayout: (sharedLayoutId: number) => Promise<void>;

  // Helpers
  getCurrentCategoryLayout: () => CategoryLayout | undefined;
  getButtonPosition: (variantId: number) => ButtonPosition | undefined;

  // Dirty state tracking (new for BUG-014)
  getDirtyFields: () => string[];
  isFieldDirty: (field: string) => boolean;
}

const LayoutContext = createContext<LayoutContextValue | undefined>(undefined);

interface LayoutProviderProps {
  children: ReactNode;
  tillId: number | null;
  initialCategoryId?: number | 'favourites' | 'all';
}

// Default/empty layout
const createDefaultLayout = (tillId: number): TillLayout => ({
  tillId: tillId || 0,
  layouts: []
});

export const LayoutProvider: React.FC<LayoutProviderProps> = ({
  children,
  tillId,
  initialCategoryId = 'favourites'
}) => {
  const { addToast } = useToast();
  const { t } = useTranslation();

  const [isEditMode, setIsEditMode] = useState(false);
  const [currentCategoryId, setCurrentCategoryId] = useState<number | 'favourites' | 'all'>(initialCategoryId);
  const [currentTillLayout, setCurrentTillLayout] = useState<TillLayout>(createDefaultLayout(tillId || 0));
  // isDirty is now computed from DirtyStateManager for backward compatibility
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [sharedLayouts, setSharedLayouts] = useState<SharedLayout[]>([]);

  // DirtyStateManager for field-level dirty tracking (BUG-014)
  const dirtyStateManagerRef = useRef<DirtyStateManager<TillLayout> | null>(null);

  // Initialize DirtyStateManager
  useEffect(() => {
    dirtyStateManagerRef.current = new DirtyStateManager<TillLayout>(createDefaultLayout(tillId || 0));
  }, []);

  // Refs for cleanup and request cancellation
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  // Cleanup on unmount
  useEffect(() => {
    // Re-arm on every mount: React 18 StrictMode double-mounts in dev, and the
    // cleanup below latches isMountedRef to false — without this the second
    // mount's successful load is discarded and isLoading never clears.
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // Update tillId when it changes
  useEffect(() => {
    if (tillId) {
      // Server-driven change, not a user edit — keep the dirty flag clean.
      suppressDirtySyncCountRef.current++;
      setCurrentTillLayout(prev => ({ ...prev, tillId }));
    }
  }, [tillId]);

  // Keep dirty tracking in sync with committed layout changes. Syncing here
  // (after commit) instead of inside the setState updater functions keeps
  // those updaters pure — React may invoke or discard an updater at any time,
  // so side effects must not live inside them.
  //
  // Commits pushed by server loads (initial fetch, tillId change, All-tab
  // batch) are counted in suppressDirtySyncCountRef and re-baseline the dirty
  // manager instead of latching isDirty. Without this, the FIRST fetched
  // layout (different from the empty default baseline) booted the POS already
  // "dirty", so the first category-tab switch always fired the discard
  // confirm (K1).
  const suppressDirtySyncCountRef = useRef(0);

  useEffect(() => {
    const manager = dirtyStateManagerRef.current;
    if (!manager) return;
    if (suppressDirtySyncCountRef.current > 0) {
      // Reset (not decrement): several batched server loads may land in one
      // commit. User edits and server loads never share a commit (different
      // tasks), so draining is safe.
      suppressDirtySyncCountRef.current = 0;
      manager.update(currentTillLayout);
      setIsDirty(false);
      // Re-baseline: server data is the new "saved" state. markSaved resolves
      // one macrotask later; a real user edit cannot land inside that window
      // (edits are drag/tap interactions), so the snapshot is safe.
      void manager.markSaved().then(() => {
        if (isMountedRef.current) {
          setIsDirty(manager.isDirty());
        }
      });
      return;
    }
    manager.update(currentTillLayout);
    setIsDirty(manager.isDirty());
  }, [currentTillLayout]);

  // Load layout for a specific category from API - defined before useEffect to avoid hoisting issues
  const loadLayoutForCategory = useCallback(async (categoryId: number | 'favourites') => {
    if (!tillId) return;

    // Cancel any in-flight request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    // Create new abort controller for this request
    abortControllerRef.current = new AbortController();
    // Capture the controller for this specific request to avoid race conditions
    const currentController = abortControllerRef.current;

    // Convert 'favourites' to special ID
    const categoryIdToFetch = categoryId === 'favourites' ? FAVOURITES_CATEGORY_ID : categoryId;

    setIsLoading(true);
    try {
      const layouts = await getTillLayout(tillId, categoryIdToFetch, currentController.signal);

      // Don't update state if component unmounted or request was aborted
      if (!isMountedRef.current || currentController.signal.aborted) {
        return;
      }

      const positions: ButtonPosition[] = sanitizePositions(layouts.map(l => ({
        variantId: l.variantId,
        gridColumn: l.gridColumn,
        gridRow: l.gridRow
      })));

      setCurrentTillLayout(prev => {
        // Update or add the category layout
        const existingIndex = prev.layouts.findIndex(l => l.categoryId === categoryIdToFetch);
        const newLayouts = [...prev.layouts];

        if (existingIndex >= 0) {
          newLayouts[existingIndex] = { categoryId: categoryIdToFetch, positions };
        } else {
          newLayouts.push({ categoryId: categoryIdToFetch, positions });
        }

        const newLayout = { ...prev, layouts: newLayouts };
        return newLayout;
      });
      // This commit is a server load, not a user edit — the dirty-sync effect
      // re-baselines instead of latching isDirty (K1: spurious boot dirty).
      suppressDirtySyncCountRef.current++;
    } catch (error) {
      // Don't log or update state if request was aborted
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      if (!isMountedRef.current) {
        return;
      }
      console.error('Error loading layout:', error);
      addToast(t('layoutContext.failedToLoadLayout'), 'error');
    } finally {
      // Only clear loading state if THIS request is still the latest one.
      // Gating on isMountedRef latches the overlay in StrictMode double-mount
      // and on aborted loads; controller identity is the correct freshness test.
      if (currentController === abortControllerRef.current) {
        setIsLoading(false);
      }
    }
  }, [tillId, addToast, t]); // Removed currentTillLayout to prevent infinite loop

  // Load layout when category changes (including favourites)
  useEffect(() => {
    if (currentCategoryId === 'favourites' && tillId) {
      loadLayoutForCategory('favourites');
    } else if (typeof currentCategoryId === 'number' && tillId) {
      loadLayoutForCategory(currentCategoryId);
    }
  }, [currentCategoryId, tillId, loadLayoutForCategory]);

  // Enter edit mode
  const enterEditMode = useCallback(() => {
    setIsEditMode(true);
    addToast(t('layoutContext.editModeEntered'), 'info');
    // Initialize DirtyStateManager with current state as baseline
    if (dirtyStateManagerRef.current) {
      dirtyStateManagerRef.current.update(currentTillLayout);
      setIsDirty(false);
    }
  }, [currentTillLayout, addToast, t]);

  // Exit edit mode
  const exitEditMode = useCallback(() => {
    setIsEditMode(false);
    // isDirty is now managed by DirtyStateManager
  }, []);

  // Set current category (guard unsaved layout changes)
  const setCurrentCategory = useCallback((categoryId: number | 'favourites' | 'all') => {
    if (isDirty && !window.confirm(t('layoutContext.discardChangesOnSwitch'))) {
      return;
    }
    setCurrentCategoryId(categoryId);
  }, [isDirty, t]);

  // Warn before leaving the page with unsaved layout changes
  useEffect(() => {
    if (!isEditMode || !isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isEditMode, isDirty]);

  // Get current category layout
  const getCurrentCategoryLayout = useCallback((): CategoryLayout | undefined => {
    // 'all' is the union of every real category's placed tiles, in fetch
    // order. The grid renderer keys buttons by variantId and positions via a
    // Map<variantId, style>, so duplicate variant placements cannot render —
    // first-wins per variantId AND per grid cell (a cell loser falls back to
    // the grid's temp-position flow). ponytail: first-wins union; a
    // conflict-aware merge only matters if tenants start mirroring variants
    // across categories with clashing cells.
    if (currentCategoryId === 'all') {
      const positions: ButtonPosition[] = [];
      const seenVariants = new Set<number>();
      const seenCells = new Set<string>();
      for (const layout of currentTillLayout.layouts) {
        if (layout.categoryId <= 0) continue; // skip the favourites sentinel
        for (const p of layout.positions) {
          const cell = `${p.gridColumn},${p.gridRow}`;
          if (seenVariants.has(p.variantId) || seenCells.has(cell)) continue;
          seenVariants.add(p.variantId);
          seenCells.add(cell);
          positions.push(p);
        }
      }
      return { categoryId: -2, positions };
    }

    // Convert 'favourites' to special ID
    const categoryIdToUse = currentCategoryId === 'favourites'
      ? FAVOURITES_CATEGORY_ID
      : currentCategoryId;

    return currentTillLayout.layouts.find(l => l.categoryId === categoryIdToUse);
  }, [currentTillLayout, currentCategoryId]);

  // Batch-fetch missing category layouts (K2: the All tab needs every
  // category's placed tiles). Reads the latest layouts from a ref so the
  // identity is stable and callers can put it in effect deps without loops;
  // already-present categories are skipped, so re-runs never re-fetch.
  const tillLayoutRef = useRef(currentTillLayout);
  useEffect(() => {
    tillLayoutRef.current = currentTillLayout;
  }, [currentTillLayout]);

  const ensureCategoryLayouts = useCallback(async (categoryIds: number[]) => {
    if (!tillId) return;
    for (const id of categoryIds) {
      if (tillLayoutRef.current.layouts.some(l => l.categoryId === id)) continue;
      await loadLayoutForCategory(id);
    }
  }, [tillId, loadLayoutForCategory]);

  // Get button position for a specific variant
  const getButtonPosition = useCallback((variantId: number): ButtonPosition | undefined => {
    const categoryLayout = getCurrentCategoryLayout();
    return categoryLayout?.positions.find(p => p.variantId === variantId);
  }, [getCurrentCategoryLayout]);

  // Update button position
  const updateButtonPosition = useCallback((
    variantId: number,
    gridColumn: number,
    gridRow: number
  ) => {
    // Convert favourites to -1
    const categoryIdToUse = currentCategoryId === 'favourites'
      ? FAVOURITES_CATEGORY_ID
      : currentCategoryId;

    if (typeof categoryIdToUse !== 'number') {
      console.warn('Cannot update position: currentCategoryId is not valid');
      return;
    }

    setCurrentTillLayout(prevLayout => {
      const newLayouts = prevLayout.layouts.map(categoryLayout => {
        if (categoryLayout.categoryId !== categoryIdToUse) {
          return categoryLayout;
        }

        // Check if position already exists for this variant
        const existingPositionIndex = categoryLayout.positions.findIndex(
          p => p.variantId === variantId
        );

        // Previous position of the dragged variant (for swap)
        const prevPos = existingPositionIndex >= 0
          ? categoryLayout.positions[existingPositionIndex]
          : undefined;

        // Collision: another variant already occupies the target cell → swap.
        // The occupant moves to the dragged variant's previous position (or to
        // the first free cell if the dragged variant was unpositioned).
        const occupant = categoryLayout.positions.find(
          p => p.variantId !== variantId && p.gridColumn === gridColumn && p.gridRow === gridRow
        );

        let newPositions: ButtonPosition[];

        if (existingPositionIndex >= 0) {
          // Update existing position
          newPositions = [...categoryLayout.positions];
          newPositions[existingPositionIndex] = { variantId, gridColumn, gridRow };
        } else {
          // Add new position
          newPositions = [
            ...categoryLayout.positions,
            { variantId, gridColumn, gridRow }
          ];
        }

        if (occupant) {
          const occupantIndex = newPositions.findIndex(p => p.variantId === occupant.variantId);
          const displaced = prevPos
            ? { variantId: occupant.variantId, gridColumn: prevPos.gridColumn, gridRow: prevPos.gridRow }
            : { variantId: occupant.variantId, ...findFirstFreeCell(newPositions, GRID_COLUMNS_DESKTOP) };
          newPositions[occupantIndex] = displaced;
        }

        return {
          ...categoryLayout,
          positions: newPositions
        };
      });

      // If category doesn't exist yet, add it
      const categoryExists = newLayouts.some(l => l.categoryId === categoryIdToUse);
      if (!categoryExists) {
        newLayouts.push({
          categoryId: categoryIdToUse,
          positions: [{ variantId, gridColumn, gridRow }]
        });
      }

      const newTillLayout = {
        ...prevLayout,
        layouts: newLayouts
      };

      return newTillLayout;
    });
  }, [currentCategoryId]);

  // Save layout to API
  const saveLayout = useCallback(async () => {
    if (!tillId) {
      console.error('Cannot save: missing tillId');
      return;
    }

    // Race condition protection: prevent save if already saving
    if (dirtyStateManagerRef.current?.getIsSaving()) {
      console.warn('Save operation already in progress, skipping');
      return;
    }

    // Convert favourites to -1
    const categoryIdToSave = currentCategoryId === 'favourites'
      ? FAVOURITES_CATEGORY_ID
      : currentCategoryId;

    if (typeof categoryIdToSave !== 'number') {
      console.error('Cannot save: invalid categoryId');
      return;
    }

    const categoryLayout = getCurrentCategoryLayout();
    if (!categoryLayout) {
      console.error('Cannot save: no layout for current category');
      return;
    }

    setIsSaving(true);
    try {
      const positions: VariantLayoutPosition[] = categoryLayout.positions.map(p => ({
        variantId: p.variantId,
        gridColumn: p.gridColumn,
        gridRow: p.gridRow
      }));

      await saveTillLayout(tillId, categoryIdToSave, positions);

      // Use dirtyStateManager.markSaved() with race condition protection
      if (dirtyStateManagerRef.current) {
        await dirtyStateManagerRef.current.markSaved();
        setIsDirty(dirtyStateManagerRef.current.isDirty());
      }

      // Show success message
      const categoryName = currentCategoryId === 'favourites' ? 'Favourites' : 'category';
      addToast(t('layoutContext.layoutSavedFor', { categoryName }), 'success');
    } catch (error) {
      console.error('Error saving layout:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      // Check if the error is related to authentication
      if (errorMessage.includes('Invalid or expired token') || errorMessage.includes('token')) {
        addToast(t('layoutContext.sessionExpired'), 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 2000);
      } else {
        addToast(t('layoutContext.failedToSaveLayout', { errorMessage }), 'error');
      }
    } finally {
      setIsSaving(false);
    }
  }, [tillId, currentCategoryId, currentTillLayout, getCurrentCategoryLayout, addToast, t]);

  // Reset layout to default (delete from API)
  const resetLayout = useCallback(async () => {
    if (!tillId) {
      console.error('Cannot reset: missing tillId');
      return;
    }

    // Convert favourites to -1
    const categoryIdToReset = currentCategoryId === 'favourites'
      ? FAVOURITES_CATEGORY_ID
      : currentCategoryId;

    if (typeof categoryIdToReset !== 'number') {
      console.error('Cannot reset: invalid categoryId');
      return;
    }

    setIsSaving(true);
    try {
      await resetTillLayout(tillId, categoryIdToReset);

      // Remove this category from current layout. Dirty-state sync happens in
      // the layout-change effect; mark the in-memory state as the new baseline
      // after commit so the reset state is considered clean.
      setCurrentTillLayout(prev => {
        const newTillLayout = {
          ...prev,
          layouts: prev.layouts.filter(l => l.categoryId !== categoryIdToReset)
        };

        return newTillLayout;
      });
      dirtyStateManagerRef.current?.reset();

      addToast(t('layoutContext.layoutResetToDefault'), 'success');
    } catch (error) {
      console.error('Error resetting layout:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      // Check if the error is related to authentication
      if (errorMessage.includes('Invalid or expired token') || errorMessage.includes('token')) {
        addToast(t('layoutContext.sessionExpired'), 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 2000);
      } else {
        addToast(t('layoutContext.failedToResetLayout', { errorMessage }), 'error');
      }
    } finally {
      setIsSaving(false);
    }
  }, [tillId, currentCategoryId, addToast, t]);

  // Discard changes and revert to saved
  const discardChanges = useCallback(() => {
    if (dirtyStateManagerRef.current) {
      // Use dirtyStateManager.discardChanges() to revert to saved state
      dirtyStateManagerRef.current.discardChanges();
      // Update currentTillLayout to match the saved state
      setCurrentTillLayout(dirtyStateManagerRef.current.getCurrentData());
      setIsDirty(dirtyStateManagerRef.current.isDirty());
    }
    exitEditMode();
  }, [exitEditMode]);

  // Get dirty fields array
  const getDirtyFields = useCallback((): string[] => {
    return dirtyStateManagerRef.current?.getDirtyFields() || [];
  }, []);

  // Check if a specific field is dirty
  const isFieldDirty = useCallback((field: string): boolean => {
    return dirtyStateManagerRef.current?.isDirty(field) || false;
  }, []);

  // Refresh shared layouts list
  const refreshSharedLayouts = useCallback(async (categoryId?: number) => {
    try {
      const layouts = await getSharedLayouts(categoryId);
      setSharedLayouts(layouts);
    } catch (error) {
      console.error('Error fetching shared layouts:', error);
    }
  }, []);

  // Save current layout as shared layout
  const saveAsSharedLayout = useCallback(async (name: string) => {
    if (!tillId) {
      console.error('Cannot save as shared: missing tillId');
      return;
    }

    // Sanitize layout name
    let sanitizedName: string;
    try {
      sanitizedName = sanitizeName(name);
    } catch (error) {
      if (error instanceof SanitizationError) {
        addToast(t('layoutContext.invalidLayoutName', { message: error.message }), 'error');
        return;
      }
      throw error;
    }

    // Convert favourites to -1
    const categoryIdToUse = currentCategoryId === 'favourites'
      ? FAVOURITES_CATEGORY_ID
      : currentCategoryId;

    if (typeof categoryIdToUse !== 'number') {
      console.error('Cannot save as shared: invalid categoryId');
      return;
    }

    const categoryLayout = getCurrentCategoryLayout();
    if (!categoryLayout || categoryLayout.positions.length === 0) {
      addToast(t('layoutContext.cannotSaveEmptyLayout'), 'error');
      return;
    }

    setIsSaving(true);
    try {
      const positions: VariantLayoutPosition[] = categoryLayout.positions.map(p => ({
        variantId: p.variantId,
        gridColumn: p.gridColumn,
        gridRow: p.gridRow
      }));

      await createSharedLayout(sanitizedName, categoryIdToUse, positions);

      addToast(t('layoutContext.sharedLayoutCreated', { sanitizedName }), 'success');

      // Refresh shared layouts list
      await refreshSharedLayouts(categoryIdToUse);
    } catch (error) {
      console.error('Error creating shared layout:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      // Check if the error is related to authentication
      if (errorMessage.includes('Invalid or expired token') || errorMessage.includes('token')) {
        addToast(t('layoutContext.sessionExpired'), 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 2000);
      } else {
        addToast(t('layoutContext.failedToCreateSharedLayout', { errorMessage }), 'error');
      }
    } finally {
      setIsSaving(false);
    }
  }, [tillId, currentCategoryId, getCurrentCategoryLayout, refreshSharedLayouts, addToast, t]);

  // Load shared layout into current till
  const loadSharedLayout = useCallback(async (sharedLayoutId: number) => {
    if (!tillId) {
      console.error('Cannot load shared layout: missing tillId');
      return;
    }

    setIsSaving(true);
    try {
      const loadedLayouts = await loadSharedLayoutToTill(sharedLayoutId, tillId);

      // Find the category of the loaded layout
      if (loadedLayouts.length > 0) {
        const categoryId = loadedLayouts[0].categoryId;

        // Convert special ID -1 back to 'favourites'
        const categoryToLoad = categoryId === FAVOURITES_CATEGORY_ID ? 'favourites' : categoryId;

        // Reload the layout for this category
        if (typeof categoryToLoad === 'number' || categoryToLoad === 'favourites') {
          await loadLayoutForCategory(categoryToLoad);

          // Switch to this category
          setCurrentCategory(categoryToLoad);
        }

        addToast(t('layoutContext.sharedLayoutLoaded'), 'success');
      }
    } catch (error) {
      console.error('Error loading shared layout:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      // Check if the error is related to authentication
      if (errorMessage.includes('Invalid or expired token') || errorMessage.includes('token')) {
        addToast(t('layoutContext.sessionExpired'), 'error');
        setTimeout(() => {
          window.location.href = '/';
        }, 2000);
      } else {
        addToast(t('layoutContext.failedToLoadSharedLayout', { errorMessage }), 'error');
      }
    } finally {
      setIsSaving(false);
    }
  }, [tillId, loadLayoutForCategory, setCurrentCategory, addToast, t]);

  const value: LayoutContextValue = {
    isEditMode,
    currentCategoryId,
    currentTillLayout,
    isDirty,
    isSaving,
    isLoading,
    enterEditMode,
    exitEditMode,
    setCurrentCategory,
    updateButtonPosition,
    saveLayout,
    resetLayout,
    discardChanges,
    loadLayoutForCategory,
    ensureCategoryLayouts,
    sharedLayouts,
    refreshSharedLayouts,
    saveAsSharedLayout,
    loadSharedLayout,
    getCurrentCategoryLayout,
    getButtonPosition,
    getDirtyFields,
    isFieldDirty
  };

  return (
    <LayoutContext.Provider value={value}>
      {children}
    </LayoutContext.Provider>
  );
};

// Custom hook to use layout context
export const useLayout = (): LayoutContextValue => {
  const context = useContext(LayoutContext);
  if (!context) {
    throw new Error('useLayout must be used within a LayoutProvider');
  }
  return context;
};
