import { apiUrl, makeApiRequest, getAuthHeaders } from './apiBase';

// Define types for the API response
export interface ProductPerformance {
  id: number;
  name: string;
  categoryId: number;
  categoryName: string;
  totalQuantity: number;
  totalRevenue: number;
  averagePrice: number;
  transactionCount: number;
}

export interface ProductPerformanceResult {
  products: ProductPerformance[];
  metadata: {
    totalCount: number;
    totalPages: number;
    currentPage: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  summary: {
    totalRevenue: number;
    totalUnitsSold: number;
    topProduct: {
      name: string;
      revenue: number;
      quantity: number;
    } | null;
  };
}

export interface AnalyticsParams {
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  productId?: number;
  categoryId?: number;
  sortBy?: 'revenue' | 'quantity' | 'name';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  includeAllProducts?: boolean;
}

export const fetchProductPerformance = async (
  params: AnalyticsParams = {}
): Promise<ProductPerformanceResult> => {
  const queryParams = new URLSearchParams();
  
  if (params.startDate) queryParams.append('startDate', params.startDate);
  if (params.endDate) queryParams.append('endDate', params.endDate);
  if (params.startTime) queryParams.append('startTime', params.startTime);
  if (params.endTime) queryParams.append('endTime', params.endTime);
  if (params.productId) queryParams.append('productId', params.productId.toString());
  if (params.categoryId) queryParams.append('categoryId', params.categoryId.toString());
  if (params.sortBy) queryParams.append('sortBy', params.sortBy);
  if (params.sortOrder) queryParams.append('sortOrder', params.sortOrder);
  if (params.page) queryParams.append('page', params.page.toString());
  if (params.limit) queryParams.append('limit', params.limit.toString());
  if (params.includeAllProducts !== undefined) {
    queryParams.append('includeAllProducts', params.includeAllProducts.toString());
  }

  const url = apiUrl(`/api/analytics/product-performance?${queryParams.toString()}`);
  const options = {
    method: 'GET',
    headers: getAuthHeaders()
  };
  
  return await makeApiRequest(url, options);
};

export interface PaymentMixItem {
  paymentMethod: string;
  count: number;
  gross: number;
  tip: number;
  net: number;
}

export interface PaymentMixResult {
  items: PaymentMixItem[];
  summary: { count: number; gross: number; tip: number; net: number };
}

export interface StaffPerformanceItem {
  userId: string;
  userName: string;
  txCount: number;
  gross: number;
  tip: number;
  avgTx: number;
}

export interface TillSalesItem {
  tillId: string;
  tillName: string;
  txCount: number;
  gross: number;
}

const fetchRangeReport = async <T>(path: string, startDate: string, endDate: string): Promise<T> => {
  const params = new URLSearchParams({ startDate, endDate });
  const url = apiUrl(`/api/analytics/${path}?${params.toString()}`);
  return (await makeApiRequest(url, { method: 'GET', headers: getAuthHeaders() })) as T;
};

export const fetchPaymentMix = (startDate: string, endDate: string): Promise<PaymentMixResult> =>
  fetchRangeReport<PaymentMixResult>('payment-mix', startDate, endDate);

// API returns an { items: [...] } envelope — unwrap it, consumers expect arrays.
export const fetchStaffPerformance = async (startDate: string, endDate: string): Promise<StaffPerformanceItem[]> =>
  (await fetchRangeReport<{ items: StaffPerformanceItem[] }>('staff-performance', startDate, endDate)).items ?? [];

export const fetchTillSales = async (startDate: string, endDate: string): Promise<TillSalesItem[]> =>
  (await fetchRangeReport<{ items: TillSalesItem[] }>('till-sales', startDate, endDate)).items ?? [];

// Raw sales-ledger export: the SERVER builds the CSV (transaction rows, voids
// included) — not the client-side Breakdown table CSV. Returns the raw
// Response so the caller can branch on 400 (tooLarge) vs blob-download.
export const fetchSalesExport = async (startDate: string, endDate: string, lang: string): Promise<Response> => {
  const params = new URLSearchParams({ from: startDate, to: endDate, lang });
  const url = apiUrl(`/api/analytics/export/sales?${params.toString()}`);
  return fetch(url, { method: 'GET', headers: getAuthHeaders() });
};

export const fetchTopPerformers = async (
  params: AnalyticsParams = {}
): Promise<ProductPerformanceResult> => {
  const queryParams = new URLSearchParams();
  
  if (params.startDate) queryParams.append('startDate', params.startDate);
  if (params.endDate) queryParams.append('endDate', params.endDate);
  if (params.startTime) queryParams.append('startTime', params.startTime);
  if (params.endTime) queryParams.append('endTime', params.endTime);
  if (params.productId) queryParams.append('productId', params.productId.toString());
  if (params.categoryId) queryParams.append('categoryId', params.categoryId.toString());
  if (params.sortBy) queryParams.append('sortBy', params.sortBy);
  if (params.sortOrder) queryParams.append('sortOrder', params.sortOrder);

  const url = apiUrl(`/api/analytics/top-performers?${queryParams.toString()}`);
  const options = {
    method: 'GET',
    headers: getAuthHeaders()
  };
  
  return await makeApiRequest(url, options);
};