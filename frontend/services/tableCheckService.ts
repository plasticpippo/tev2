import { apiUrl, getAuthHeaders, notifyUpdates } from './apiBase';
import type { OrderItem, TableCheck } from '@shared/types';
import type { TransactionDocumentInfo } from '@shared/types';
import i18n from '../src/i18n';

// Table checks are the first-class open orders attached to a restaurant table.
// They are fully independent of tabs; the only bridge is the explicit transfer
// operation (see transferCheckItems below) which can move items between a
// TableCheck and a Tab in either direction.

// GET /api/table-checks — list all checks, optionally filtered by tableId
export const getTableChecks = async (tableId?: string): Promise<TableCheck[]> => {
  try {
    const url = tableId
      ? apiUrl(`/api/table-checks?tableId=${encodeURIComponent(tableId)}`)
      : apiUrl('/api/table-checks');
    const response = await fetch(url, {
      headers: getAuthHeaders(),
      credentials: 'include',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    return await response.json();
  } catch (error) {
    console.error('Error fetching table checks:', error);
    throw error;
  }
};

// Fetch a single check by id. Used to refresh the latest version/tillId/etc.
// after an optimistic-lock conflict before retrying a save.
export const getTableCheck = async (checkId: string): Promise<TableCheck> => {
  try {
    const response = await fetch(apiUrl(`/api/table-checks/${checkId}`), {
      headers: getAuthHeaders(),
      credentials: 'include',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    return await response.json();
  } catch (error) {
    console.error('Error fetching table check:', error);
    throw error;
  }
};

// Create (no id) or update (with id) a table check.
export const saveTableCheck = async (
  checkData: Omit<TableCheck, 'id' | 'createdAt' | 'updatedAt' | 'version' | 'name'> & {
    id?: string;
    version?: number;
    name?: string;
  }
): Promise<TableCheck> => {
  try {
    const method = checkData.id ? 'PUT' : 'POST';
    const url = checkData.id
      ? apiUrl(`/api/table-checks/${checkData.id}`)
      : apiUrl('/api/table-checks');

    const response = await fetch(url, {
      method,
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(checkData),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const saved = await response.json();
    notifyUpdates();
    return saved;
  } catch (error) {
    console.error('Error saving table check:', error);
    throw error;
  }
};

// Append items to a check server-side (POST /api/table-checks/:id/items). The
// server merges by variantId inside one DB transaction, so concurrent adds
// from two terminals cannot lose items (a blind PUT full-replace can).
export const appendTableCheckItems = async (checkId: string, items: any[]): Promise<TableCheck> => {
  try {
    const response = await fetch(apiUrl(`/api/table-checks/${checkId}/items`), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ items }),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const saved = await response.json();
    notifyUpdates();
    return saved;
  } catch (error) {
    console.error('Error appending items to table check:', error);
    throw error;
  }
};

// Payment payload for the split-payment endpoint (POST /:id/pay). Mode A sends
// items only; mode B sends amount + the derived item coverage. The backend
// validates sum(items) === amount cent-exact.
export interface PayTableOrderPayload {
  items: OrderItem[];
  amount?: number;
  method: string;
  idempotencyKey: string;
  tip?: number;
  issueReceipt?: boolean;
}

// POST /api/table-checks/:id/pay — settle part of a table order inside one DB
// transaction: transaction + stock + item decrement + payment record. The
// response carries the updated order (items/payments/status).
export const payTableOrder = async (checkId: string, payload: PayTableOrderPayload): Promise<{ transaction: unknown; order: TableCheck; receipt?: TransactionDocumentInfo }> => {
  try {
    const response = await fetch(apiUrl(`/api/table-checks/${checkId}/pay`), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const result = await response.json();
    notifyUpdates();
    return result;
  } catch (error) {
    console.error('Error paying table order items:', error);
    throw error;
  }
};

// Admin-only close/delete of a check.
export const deleteTableCheck = async (checkId: string): Promise<void> => {
  try {
    const response = await fetch(apiUrl(`/api/table-checks/${checkId}`), {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    notifyUpdates();
  } catch (error) {
    console.error('Error deleting table check:', error);
    throw error;
  }
};

// Mark a single check as bill_requested (table aggregate status is recomputed
// server-side).
export const requestCheckBill = async (checkId: string): Promise<{ tableId: string }> => {
  try {
    const response = await fetch(apiUrl(`/api/table-checks/${checkId}/request-bill`), {
      method: 'PUT',
      headers: getAuthHeaders(),
      credentials: 'include',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const result = await response.json();
    notifyUpdates();
    return result;
  } catch (error) {
    console.error('Error requesting check bill:', error);
    throw error;
  }
};

// Discriminated source/destination for cross-feature transfer (check <-> tab).
export interface CheckTransferEndpoint {
  kind: 'check' | 'tab';
  id: string | number;
}

export interface CheckTransferDestination {
  kind: 'check' | 'tab';
  // id is required for an existing destination. For a brand-new tab destination,
  // omit id and provide newName + tillId + tillName instead.
  id?: string | number;
  newName?: string;
  tillId?: number;
  tillName?: string;
}

// PUT /api/table-checks/transfer — atomically move items between a source and a
// destination, where either may be a TableCheck or a Tab.
export const transferCheckItems = async (
  source: CheckTransferEndpoint,
  destination: CheckTransferDestination,
  itemsToMove: any[]
): Promise<{ destinationId: string | number; destinationKind: string; sourceDeleted: boolean }> => {
  try {
    const response = await fetch(apiUrl('/api/table-checks/transfer'), {
      method: 'PUT',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ source, destination, itemsToMove }),
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
    }
    const result = await response.json();
    notifyUpdates();
    return result;
  } catch (error) {
    console.error('Error transferring items:', error);
    throw error;
  }
};
