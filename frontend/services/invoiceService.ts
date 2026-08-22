import { makeApiRequest, apiUrl, getAuthHeaders, notifyUpdates } from './apiBase';
import type {
  Invoice,
  CreateInvoiceInput,
  UpdateInvoiceInput,
  IssueInvoiceInput,
  VoidInvoiceInput,
  InvoiceListFilters,
  PaginatedResponse,
} from '../../shared/types';
import i18n from '../src/i18n';

async function request<T>(
  url: string,
  method: string,
  body?: unknown,
  fallbackKey?: string
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: getAuthHeaders(),
    credentials: 'include',
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message || errorData.error || i18n.t(fallbackKey || 'api.httpError', { status: response.status })
    );
  }

  const result = await response.json();
  notifyUpdates();
  return result.data !== undefined ? result.data : result;
}

export const getInvoices = async (filters?: InvoiceListFilters): Promise<PaginatedResponse<Invoice>> => {
  const params = new URLSearchParams();
  if (filters?.page) params.append('page', String(filters.page));
  if (filters?.limit) params.append('limit', String(filters.limit));
  if (filters?.invoiceNumber) params.append('invoiceNumber', filters.invoiceNumber);
  if (filters?.transactionId) params.append('transactionId', String(filters.transactionId));
  if (filters?.customerId) params.append('customerId', String(filters.customerId));
  if (filters?.status) params.append('status', filters.status);
  if (filters?.generationStatus) params.append('generationStatus', filters.generationStatus);
  if (filters?.issuedAtFrom) params.append('issuedAtFrom', filters.issuedAtFrom);
  if (filters?.issuedAtTo) params.append('issuedAtTo', filters.issuedAtTo);
  if (filters?.createdAtFrom) params.append('createdAtFrom', filters.createdAtFrom);
  if (filters?.createdAtTo) params.append('createdAtTo', filters.createdAtTo);
  if (filters?.sortBy) params.append('sortBy', filters.sortBy);
  if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder);

  const queryString = params.toString();
  const result = await makeApiRequest(apiUrl(`/api/invoices${queryString ? `?${queryString}` : ''}`));
  return {
    data: result.invoices || result.data || [],
    pagination: result.pagination,
  };
};

export const getInvoice = async (id: number): Promise<Invoice> => {
  const result = await makeApiRequest(apiUrl(`/api/invoices/${id}`));
  return result.data;
};

export const getInvoiceByTransactionId = async (transactionId: number): Promise<Invoice | null> => {
  const result = await makeApiRequest(apiUrl(`/api/invoices/transaction/${transactionId}`));
  return result.data ?? null;
};

export const createInvoice = async (data: CreateInvoiceInput): Promise<Invoice> => {
  return request<Invoice>(apiUrl('/api/invoices'), 'POST', data, 'invoices.createFailed');
};

export const updateInvoice = async (id: number, data: UpdateInvoiceInput): Promise<Invoice> => {
  return request<Invoice>(apiUrl(`/api/invoices/${id}`), 'PUT', data, 'invoices.updateFailed');
};

export const issueInvoice = async (id: number, data?: IssueInvoiceInput): Promise<Invoice> => {
  return request<Invoice>(apiUrl(`/api/invoices/${id}/issue`), 'POST', data ?? {}, 'invoices.issueFailed');
};

export const voidInvoice = async (id: number, data: VoidInvoiceInput): Promise<Invoice> => {
  return request<Invoice>(apiUrl(`/api/invoices/${id}/void`), 'POST', data, 'invoices.voidFailed');
};

export const retryInvoiceGeneration = async (id: number): Promise<Invoice> => {
  return request<Invoice>(apiUrl(`/api/invoices/${id}/retry`), 'POST', undefined, 'invoices.retryFailed');
};

export const regenerateInvoicePdf = async (id: number): Promise<Invoice> => {
  return request<Invoice>(apiUrl(`/api/invoices/${id}/regenerate-pdf`), 'POST', undefined, 'invoices.pdfRegenerateFailed');
};

export const getInvoicePdf = async (id: number): Promise<Blob> => {
  const response = await fetch(apiUrl(`/api/invoices/${id}/pdf`), {
    headers: getAuthHeaders(),
    credentials: 'include',
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error?.message || errorData.error || i18n.t('invoices.pdfRetrieveFailed'));
  }

  return response.blob();
};

export const downloadInvoicePdf = async (invoice: Invoice): Promise<void> => {
  const blob = await getInvoicePdf(invoice.id);
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `invoice-${invoice.invoiceNumber.replace(/\//g, '-')}.pdf`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.URL.revokeObjectURL(url);
};
