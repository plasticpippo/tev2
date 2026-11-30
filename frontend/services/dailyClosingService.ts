import { makeApiRequest, apiUrl, getAuthHeaders, notifyUpdates } from './apiBase';
import type { DailyClosing } from './apiBase';

// Daily Closings
export const getDailyClosings = async (dateFrom?: string, dateTo?: string, days?: number): Promise<DailyClosing[]> => {
  const cacheKey = `getDailyClosings_${dateFrom || ''}_${dateTo || ''}_${days ?? ''}`;
  try {
    let url = apiUrl('/api/daily-closings');
    const params = new URLSearchParams();
    if (dateFrom) params.append('dateFrom', dateFrom);
    if (dateTo) params.append('dateTo', dateTo);
    if (days !== undefined) params.append('days', String(days));

    if (params.toString()) {
      url += `?${params.toString()}`;
    }
    
    const result = await makeApiRequest(url, undefined, cacheKey);
    return result;
  } catch (error) {
    console.error('Error fetching daily closings:', error);
    throw error;
  }
};

// userId is the user's publicId (UUID string); backend resolves to Int.
export const createDailyClosing = async (closedAt: string, userId: string): Promise<DailyClosing> => {
  try {
    const response = await fetch(apiUrl('/api/daily-closings'), {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ closedAt, userId, summary: {} }) // Summary will be calculated on the backend
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || `HTTP error! status: ${response.status}`;
      throw new Error(errorMessage);
    }
    const savedClosing = await response.json();
    notifyUpdates();
    return savedClosing;
  } catch (error) {
    console.error('Error creating daily closing:', error);
    throw error;
 }
};