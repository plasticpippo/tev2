import i18n from '../src/i18n';

export const formatCurrency = (amount: number | string | null | undefined): string => {
    // Format as EUR currency with € symbol prefix and comma as decimal separator
    if (amount === null || amount === undefined) {
        return '€0,00';
    }
    // Convert string to number if needed (backend returns Decimal as string)
    const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
    // Handle NaN cases
    if (isNaN(numAmount)) {
        return '€0,00';
    }
    // Negative amounts read "-€10,00" (sign before the symbol), never "€-10,00".
    const sign = numAmount < 0 ? '-' : '';
    return `${sign}€${Math.abs(numAmount).toFixed(2).replace('.', ',')}`;
};

/**
 * Format a cost value with specified decimal places (default 6)
 * Uses manual toFixed() for consistency with formatCurrency
 * Output format: €1,234567 (6 decimal places)
 */
export const formatCost = (amount: number | string | null | undefined, decimals: number = 6): string => {
    if (amount === null || amount === undefined) return `€${(0).toFixed(decimals).replace('.', ',')}`;
    const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
    if (isNaN(numAmount)) return `€${(0).toFixed(decimals).replace('.', ',')}`;
    const sign = numAmount < 0 ? '-' : '';
    return `${sign}€${Math.abs(numAmount).toFixed(decimals).replace('.', ',')}`;
};

/** Percent with the house comma decimal separator: "-35,7%" (1 decimal default). */
export const formatPercent = (value: number | string | null | undefined, decimals: number = 1): string => {
    const num = typeof value === 'string' ? parseFloat(value) : value;
    if (num === null || num === undefined || isNaN(num)) return `${(0).toFixed(decimals).replace('.', ',')}%`;
    return `${num.toFixed(decimals).replace('.', ',')}%`;
};

/** Human elapsed minutes ('52m' / '4h 05m' / '3d 14h') — one formatter for the
 * floor-plan chips and the Conti tab cards (T10.1: raw '5371 min' unreadable). */
export const formatElapsed = (minutes: number | null | undefined): string => {
    if (minutes == null) return '';
    if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
    if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
    return `${minutes}m`;
};

export function getLocale(): string {
    const lang = i18n.language || 'en';
    if (lang.startsWith('it')) return 'it-IT';
    if (lang.startsWith('en')) return 'en-GB';
    return 'en-GB';
}

export const formatDate = (dateString: string): string => {
    return new Date(dateString).toLocaleString(getLocale(), {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

/** Date without time, house style "20/04/2026" (same dd/mm/yyyy as formatDate). */
export const formatDateOnly = (dateString: string): string => {
    // A date-only ISO string ("2026-08-20") parses as UTC midnight; build it as a
    // local date so the displayed day never shifts with the viewer's timezone.
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
    const date = isoDate
        ? new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]))
        : new Date(dateString);
    return date.toLocaleDateString(getLocale(), {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
    });
}

/**
 * One spelling per payment method for display and grouping ('Cash' | 'Card').
 * Older rows were stored with mixed casings ('CASH', 'cash', 'card'); the backend
 * now canonicalises on write, so this only heals what is already in the DB.
 */
export const normalizePaymentMethod = (method: string | null | undefined): string => {
    const raw = (method ?? '').trim();
    const lower = raw.toLowerCase();
    if (lower === 'cash') return 'Cash';
    if (lower === 'card') return 'Card';
    return raw || 'Other';
};