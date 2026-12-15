import i18n from '../src/i18n';
import { makeApiRequest, apiUrl, getAuthHeaders, notifyUpdates } from './apiBase';
import type { Settings } from '../../shared/types';

// Settings
export const getSettings = async (): Promise<Settings> => {
  const cacheKey = 'getSettings';
  try {
    const result = await makeApiRequest(apiUrl('/api/settings'), { headers: getAuthHeaders() }, cacheKey);
    return result;
  } catch (error) {
    console.error(i18n.t('settingService.errorFetchingSettings'), error);
    throw error;
  }
};

export const saveSettings = async (settings: Settings): Promise<void> => {
  try {
    // The receipt/invoice blocks are server-owned fiscal state: callers spread
    // the Settings captured at page load, so a receipt issued meanwhile makes
    // the stale currentNumber look like a decrease and the backend 409s the
    // whole save ("Receipt counter cannot be decreased"). Nothing in the UI
    // edits these blocks, and the backend keeps its stored values when a field
    // is omitted (per-field merge) — strip them instead of echoing page state.
    // (undefined fields are dropped by JSON.stringify.)
    const body = { ...settings, receipt: undefined } as Settings & { invoice?: unknown };
    delete body.invoice;
    const response = await fetch(apiUrl('/api/settings'), {
      method: 'PUT',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify(body)
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errorMessage = errorData.error || i18n.t('api.httpError', { status: response.status });
      throw new Error(errorMessage);
    }
    notifyUpdates();
  } catch (error) {
    console.error(i18n.t('settingService.errorSavingSettings'), error);
    throw error;
  }
};