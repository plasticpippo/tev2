import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { TillSetupScreen } from '../../components/TillSetupScreen';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const tills = [
  { id: 1, name: 'Main Bar', tenantId: 1 },
  { id: 2, name: 'Patio', tenantId: 1 },
];

describe('TillSetupScreen', () => {
  it('renders a button per till and selects the tapped one', () => {
    const onTillSelect = vi.fn();
    render(<TillSetupScreen tills={tills as any} onTillSelect={onTillSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Main Bar' }));
    expect(onTillSelect).toHaveBeenCalledWith(1);
  });

  it('shows the logout escape hatch only when onLogout is passed', () => {
    const onLogout = vi.fn();
    const { rerender } = render(<TillSetupScreen tills={tills as any} onTillSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'common:buttons.logout' })).toBeNull();
    rerender(<TillSetupScreen tills={tills as any} onTillSelect={vi.fn()} onLogout={onLogout} />);
    fireEvent.click(screen.getByRole('button', { name: 'common:buttons.logout' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows the no-tills message when the list is empty', () => {
    render(<TillSetupScreen tills={[]} onTillSelect={vi.fn()} />);
    expect(screen.getByText('tillSetupScreen.noTillsConfigured')).toBeInTheDocument();
  });
});
