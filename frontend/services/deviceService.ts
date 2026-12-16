import { apiUrl, getAuthHeaders } from './apiBase';
import i18n from '../src/i18n';

// Device registry (admin): metadata about till terminals, keyed by the
// client-generated UUID the FE sends as X-Device-Id. Wire ids are publicIds.

export interface DeviceInfo {
  publicId: string;
  name: string;
  status: 'ACTIVE' | 'BANNED';
  lastSeenAt: string | null;
  lastUserName: string | null;
  lastIp: string | null;
  tillName: string | null;
  /** True for the terminal making the request (matched on X-Device-Id). */
  isCurrent?: boolean;
}

const request = async (url: string, method: string, body?: unknown): Promise<any> => {
  const response = await fetch(url, {
    method,
    headers: getAuthHeaders(),
    credentials: 'include',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || i18n.t('api.httpError', { status: response.status }));
  }
  return response.json();
};

export const getDevices = (): Promise<DeviceInfo[]> =>
  request(apiUrl('/api/devices'), 'GET');

export const renameDevice = (publicId: string, name: string): Promise<DeviceInfo> =>
  request(apiUrl(`/api/devices/${publicId}`), 'PATCH', { name });

export const setDeviceStatus = (publicId: string, status: 'ACTIVE' | 'BANNED'): Promise<DeviceInfo> =>
  request(apiUrl(`/api/devices/${publicId}`), 'PATCH', { status });
