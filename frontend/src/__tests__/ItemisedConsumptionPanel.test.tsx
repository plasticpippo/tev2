import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { ItemisedConsumptionPanel } from '../../components/itemised-consumption/ItemisedConsumptionPanel';
// The service mock cuts the import chain (services → apiBase → i18n), so
// initialize react-i18next explicitly and preload the admin namespace — the
// enum assertions need the real it-locale strings resolved before render.
import i18n from '../i18n';
import type { ConsumptionReportTotal } from '../../../shared/types';

const totals: ConsumptionReportTotal[] = [
  { stockItemId: 1, stockItemName: 'Mozzarella', stockItemType: 'Sellable Good', totalQuantity: 3 },
  { stockItemId: 2, stockItemName: 'Farina', stockItemType: 'Ingredient', totalQuantity: 1.5 },
];

vi.mock('../../services/consumptionService', () => ({
  getConsumptionReport: vi.fn(async () => ({ details: [], totals })),
}));

// The bug is in the panel's totals table; the filter/table children only add
// fetch chains and duplicate markup.
vi.mock('../../components/itemised-consumption/ItemisedConsumptionFilter', () => ({
  ItemisedConsumptionFilter: () => null,
}));
vi.mock('../../components/itemised-consumption/ItemisedConsumptionTable', () => ({
  ItemisedConsumptionTable: () => null,
}));

describe('ItemisedConsumptionPanel totals table', () => {
  beforeAll(async () => {
    await i18n.loadNamespaces(['admin']);
    await i18n.changeLanguage('it');
  });

  it('translates the Sellable Good enum instead of rendering it raw', async () => {
    render(<ItemisedConsumptionPanel categories={[]} stockItems={[]} />);

    expect(await screen.findByText('Beni Vendibili')).toBeInTheDocument();
    expect(screen.queryByText('Sellable Good')).not.toBeInTheDocument();
  });

  it('translates the Ingredient enum', async () => {
    render(<ItemisedConsumptionPanel categories={[]} stockItems={[]} />);

    expect(await screen.findByText('Ingrediente')).toBeInTheDocument();
    expect(screen.queryByText('Ingredient')).not.toBeInTheDocument();
  });
});
