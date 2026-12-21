import React from 'react';
import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, describe, it, expect } from 'vitest';
import { ToastProvider, useToast, ToastAction } from '../../contexts/ToastContext';
import ToastContainer from '../../components/ToastContainer';

// Bug 039: the extended toast system renders an optional action button (the
// 30s "Undo" on deleted tables/rooms uses it). Harness captures addToast so a
// test can fire a toast with an action and click it.
let fire: (message: string, action?: ToastAction) => void;
let dismissLast: () => void;
const Harness: React.FC = () => {
  const { addToast, removeToast, toasts } = useToast();
  fire = (message, action) => addToast(message, 'success', 60000, action);
  dismissLast = () => {
    const last = toasts[toasts.length - 1];
    if (last) removeToast(last.id);
  };
  return null;
};

describe('toast action (bug 039)', () => {
  it('renders the action button and calls it, then dismisses the toast', () => {
    const onClick = vi.fn();
    render(
      <ToastProvider>
        <Harness />
        <ToastContainer />
      </ToastProvider>
    );

    act(() => fire('Table "Table 1" deleted', { label: 'Undo', onClick }));

    const button = screen.getByRole('button', { name: 'Undo' });
    act(() => button.click());

    expect(onClick).toHaveBeenCalledTimes(1);
    // Acting on the toast dismisses it (the offer is stale once used)
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByText('Table "Table 1" deleted')).not.toBeInTheDocument();
  });

  it('renders no action button when the toast has none (back-compat)', () => {
    render(
      <ToastProvider>
        <Harness />
        <ToastContainer />
      </ToastProvider>
    );

    act(() => fire('Plain toast'));
    act(() => dismissLast());

    expect(screen.queryByText('Plain toast')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });
});
