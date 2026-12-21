import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import ConfirmationModal from '../../components/ConfirmationModal';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('ConfirmationModal', () => {
  it('renders title and message when a title is given', () => {
    render(<ConfirmationModal show title="My Title" message="msg" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'My Title' })).toBeInTheDocument();
    expect(screen.getByText('msg')).toBeInTheDocument();
  });

  it('renders only the message when title is omitted', () => {
    render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('msg')).toBeInTheDocument();
  });

  it('focuses the Cancel button on open', () => {
    render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'buttons.cancel' })).toHaveFocus();
  });

  it('closes on Escape (cancel)', async () => {
    const onCancel = vi.fn();
    render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={onCancel} />);
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop click (cancel) but not on clicks inside the card', () => {
    const onCancel = vi.fn();
    render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId('confirmation-backdrop'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('ignores clicks inside the modal card', () => {
    const onCancel = vi.fn();
    render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByText('msg'));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('does not register handlers while closed', async () => {
    const onCancel = vi.fn();
    render(<ConfirmationModal show={false} message="msg" onConfirm={vi.fn()} onCancel={onCancel} />);
    await userEvent.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('renders the error banner above the buttons when error is set', () => {
    render(<ConfirmationModal show message="msg" error="Room still has tables" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const banner = screen.getByText('Room still has tables');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveClass('bg-red-900', 'text-red-100');
  });

  it('renders no error banner when error is omitted', () => {
    const { container } = render(<ConfirmationModal show message="msg" onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(container.querySelector('.bg-red-900')).toBeNull();
  });
});
