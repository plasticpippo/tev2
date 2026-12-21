import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { ItemisedConsumptionFilter } from '../../components/itemised-consumption/ItemisedConsumptionFilter';
// Filter has no service import chain — the real i18n instance is enough to
// resolve the it-locale inline-error string.
import i18n from '../i18n';

const dateInputs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLInputElement>('input[type="date"]'));

describe('ItemisedConsumptionFilter invalid-range guard (bug 019)', () => {
  beforeAll(async () => {
    await i18n.loadNamespaces(['admin']);
    await i18n.changeLanguage('it');
  });

  it('fires onFilterChange for a valid range', () => {
    const onFilterChange = vi.fn();
    const { container } = render(
      <ItemisedConsumptionFilter categories={[]} stockItems={[]} onFilterChange={onFilterChange} />
    );
    const [start, end] = dateInputs(container);
    fireEvent.change(start, { target: { value: '2026-12-01' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({ startDate: '2026-12-01' });
    fireEvent.change(end, { target: { value: '2026-12-31' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({ startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('blocks the request and shows the inline error when start > end', () => {
    const onFilterChange = vi.fn();
    const { container } = render(
      <ItemisedConsumptionFilter categories={[]} stockItems={[]} onFilterChange={onFilterChange} />
    );
    const [start, end] = dateInputs(container);
    fireEvent.change(start, { target: { value: '2026-12-31' } });
    fireEvent.change(end, { target: { value: '2026-12-01' } });
    // The reversed pair must never reach the report fetch.
    expect(onFilterChange).not.toHaveBeenCalledWith(expect.objectContaining({ endDate: '2026-12-01' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'La data di inizio deve essere precedente alla data di fine.'
    );
  });

  it('blocks typed garbage like 61231-02-02 (never fires a request)', () => {
    const onFilterChange = vi.fn();
    const { container } = render(
      <ItemisedConsumptionFilter categories={[]} stockItems={[]} onFilterChange={onFilterChange} />
    );
    const [start, end] = dateInputs(container);
    fireEvent.change(start, { target: { value: '2026-12-01' } });
    fireEvent.change(end, { target: { value: '61231-02-02' } });
    expect(onFilterChange).not.toHaveBeenCalledWith(expect.objectContaining({ endDate: '61231-02-02' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
