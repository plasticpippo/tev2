import { makeApiRequest, apiUrl, getAuthHeaders, notifyUpdates } from './apiBase';
import type { Transaction, Tab, OrderItem, TransactionConsumption, InventoryAuditResult, TransactionDocumentInfo } from '../../shared/types';
import i18n from '../src/i18n';

// Transactions
export const getTransactions = async (): Promise<Transaction[]> => {
  const cacheKey = 'getTransactions';
  try {
    const result = await makeApiRequest(apiUrl('/api/transactions'), undefined, cacheKey);
    return result;
  } catch (error) {
    console.error(i18n.t('transactionService.errorFetchingTransactions'), error);
    throw error;
  }
};

// Void a transaction and restore stock
export interface VoidTransactionResponse {
  message: string;
  transaction: Transaction;
  restoredItems: Array<{
    stockItemId: string;
    name: string;
    quantity: number;
  }>;
}

export const voidTransaction = async (
  transactionId: number,
  reason: string
): Promise<VoidTransactionResponse> => {
  try {
    const response = await fetch(apiUrl(`/api/transactions/${transactionId}/void`), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ reason })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }

    const result = await response.json();
    notifyUpdates();
    return result;
  } catch (error) {
    console.error('Error voiding transaction:', error);
    throw error;
  }
};


// Tabs
export const getTabs = async (): Promise<Tab[]> => {
  const cacheKey = 'getTabs';
  try {
    const result = await makeApiRequest(apiUrl('/api/tabs'), undefined, cacheKey);
    return result;
  } catch (error) {
    console.error(i18n.t('transactionService.errorFetchingTabs'), error);
    throw error;
  }
};

// name is optional on create: the server auto-numbers nameless tabs ("Tab N").
// `version` is assigned server-side on create and used for optimistic locking on update.
export const saveTab = async (tabData: Omit<Tab, 'id' | 'name' | 'version'> & { id?: number; name?: string; version?: number }): Promise<Tab> => {
  try {
    const method = tabData.id ? 'PUT' : 'POST';
    const url = tabData.id ? apiUrl(`/api/tabs/${tabData.id}`) : apiUrl('/api/tabs');

    const response = await fetch(url, {
      method,
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(tabData)
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    const savedTab = await response.json();
    notifyUpdates();
    return savedTab;
  } catch (error) {
    console.error(i18n.t('transactionService.errorSavingTab'), error);
    throw error;
  }
};

// Rename-only update (bug 009): PUT /api/tabs/:id with { name, version } —
// the handler treats a present `items` key as a full replace, so a rename must
// never carry items (concurrent appends could not be clobbered otherwise);
// `version` is the optimistic lock the backend requires on every update.
export const renameTab = async (tabId: number, name: string, version: number): Promise<Tab> => {
  try {
    const response = await fetch(apiUrl(`/api/tabs/${tabId}`), {
      method: 'PUT',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ name, version })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    const savedTab = await response.json();
    notifyUpdates();
    return savedTab;
  } catch (error) {
    console.error(i18n.t('transactionService.errorSavingTab'), error);
    throw error;
  }
};

// Append cart items to a tab server-side (POST /api/tabs/:id/items). The
// server merges by variantId inside one DB transaction, so concurrent adds
// from two terminals cannot lose items (a blind PUT full-replace can).
export const appendTabItems = async (tabId: number, items: OrderItem[]): Promise<Tab> => {
  try {
    const response = await fetch(apiUrl(`/api/tabs/${tabId}/items`), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ items })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    const savedTab = await response.json();
    notifyUpdates();
    return savedTab;
  } catch (error) {
    console.error(i18n.t('transactionService.errorSavingTab'), error);
    throw error;
  }
};

export const deleteTab = async (tabId: number): Promise<void> => {
  try {
    const response = await fetch(apiUrl(`/api/tabs/${tabId}`), {
      method: 'DELETE',
      headers: getAuthHeaders(),
      credentials: 'include'
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    notifyUpdates();
  } catch (error) {
    console.error(i18n.t('transactionService.errorDeletingTab'), error);
    throw error;
  }
};

export const updateMultipleTabs = async (tabsToUpdate: Tab[]): Promise<void> => {
  // For now, update each tab individually
  const promises = tabsToUpdate.map(tab => saveTab(tab));
  await Promise.all(promises);
  notifyUpdates();
};

export interface TransferDestination {
  type: 'existing' | 'new';
  id?: number;
  name?: string;
  tillId?: number;
  tillName?: string;
}

export const transferTabItems = async (
  sourceTabId: number,
  destination: TransferDestination,
  itemsToMove: OrderItem[]
): Promise<{ destinationTab: Tab; sourceTabDeleted: boolean }> => {
  try {
    const response = await fetch(apiUrl('/api/tabs/transfer'), {
      method: 'PUT',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({
        sourceTabId,
        destination,
        itemsToMove
      })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }

    const result = await response.json();
    notifyUpdates();
    return result;
  } catch (error) {
    console.error(i18n.t('transactionService.errorTransferringItems'), error);
    throw error;
  }
};

// Atomic payment processing - handles transaction + stock + order session + tab in one call
// body-carried userId is the user's publicId (UUID string); the backend
// resolves it to the internal Int id.
export interface ProcessPaymentData {
  items: Transaction['items'];
  subtotal: number;
  tax: number;
  tip: number;
  paymentMethod: string;
  userId: string;
  userName: string;
  tillId: number;
  tillName: string;
  discount?: number;
  discountReason?: string;
  activeTabId?: number;
  activeTableCheckId?: string;
  idempotencyKey: string;
  issueReceipt?: boolean;
  /** Preferred document flow: 'receipt' | 'invoice' | 'none'. Overrides issueReceipt when set. */
  issueDocument?: 'receipt' | 'invoice' | 'none';
  /** Required when issuing an invoice from the payment modal */
  invoiceCustomerId?: number;
}

// Helper to delay execution for retry backoff
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Response of POST /api/transactions/process-payment: the transaction plus
// whichever fiscal document was issued alongside it. The document summaries use
// TransactionDocumentInfo (not Transaction.receipt/invoice) — that is the shape
// the endpoint returns.
export interface ProcessPaymentResponse extends Omit<Transaction, 'receipt' | 'invoice'> {
  receipt?: TransactionDocumentInfo;
  invoice?: TransactionDocumentInfo;
  /** Set when the payment succeeded but receipt/invoice issuance failed */
  documentError?: string;
}

export const processPayment = async (
	paymentData: ProcessPaymentData,
	maxRetries: number = 3
): Promise<ProcessPaymentResponse> => {
	let lastError: Error | null = null;

	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		try {
			const response = await fetch(apiUrl('/api/transactions/process-payment'), {
				method: 'POST',
				headers: getAuthHeaders(),
				credentials: 'include',
				body: JSON.stringify(paymentData)
			});

			if (!response.ok) {
				const errorData = await response.json().catch(() => ({}));
				const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });

				if (response.status === 409 && attempt < maxRetries) {
					const backoffMs = 100 * Math.pow(2, attempt);
					await delay(backoffMs);
					continue;
				}

				throw new Error(errorMessage);
			}

			const result = await response.json();
			notifyUpdates();
			return result;
		} catch (error) {
			lastError = error instanceof Error ? error : new Error(String(error));

			const isNetworkError = error instanceof TypeError;

			if (attempt === maxRetries || !isNetworkError) {
				console.error(i18n.t('transactionService.errorProcessingPayment'), error);
				throw lastError;
			}

			const backoffMs = 100 * Math.pow(2, attempt);
			await delay(backoffMs);
		}
	}

	throw lastError || new Error('Payment processing failed after multiple attempts');
};

// Get inventory consumption for a transaction
export const getTransactionConsumption = async (transactionId: number): Promise<TransactionConsumption> => {
  try {
    const response = await fetch(apiUrl(`/api/transactions/${transactionId}/consumption`), {
      headers: getAuthHeaders(),
      credentials: 'include'
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }

    return await response.json();
  } catch (error) {
    console.error('Error fetching transaction consumption:', error);
    throw error;
  }
};

// Get inventory audit report
export const getInventoryAudit = async (filters?: { from?: string; to?: string }): Promise<InventoryAuditResult> => {
  try {
    const params = new URLSearchParams();
    if (filters?.from) params.append('from', filters.from);
    if (filters?.to) params.append('to', filters.to);

    const url = apiUrl(`/api/transactions/inventory-audit${params.toString() ? '?' + params.toString() : ''}`);

    const response = await fetch(url, {
      headers: getAuthHeaders(),
      credentials: 'include'
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }

    return await response.json();
  } catch (error) {
    console.error('Error fetching inventory audit:', error);
    throw error;
  }
};