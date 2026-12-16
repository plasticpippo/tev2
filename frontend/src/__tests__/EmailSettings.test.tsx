import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EmailSettings } from '../../components/EmailSettings';
import type { Settings } from '../../../shared/types';

// EmailSettings resolves translations through the real i18n instance.
import '../i18n';

const base: Settings['email'] = {
  enabled: false,
  smtpHost: null,
  smtpPort: 587,
  smtpUser: null,
  smtpPassword: '********',
  fromAddress: null,
  fromName: null,
  smtpSecure: true,
  autoEmailReceipts: false,
};

// DOM order of text inputs: SMTP Host, SMTP Username, From Name.
const textInputs = (container: HTMLElement) =>
  container.querySelectorAll<HTMLInputElement>('input[type="text"]');

describe('EmailSettings auto-save (C17)', () => {
  beforeEach(() => {
    localStorage.setItem('i18nextLng', 'en');
  });

  // The admin namespace lazy-loads; wait for it so t() resolves real strings.
  const renderLoaded = (onUpdate: (s: Settings['email']) => void | Promise<void>, settings: Settings['email'] = base) => {
    const utils = render(<EmailSettings settings={settings} onUpdate={onUpdate} />);
    return utils;
  };

  it('does not save and shows field errors when enabling with an incomplete config', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const { container } = renderLoaded(onUpdate);
    await screen.findByText('Email Settings');

    fireEvent.click(container.querySelector<HTMLInputElement>('#emailEnabled')!);

    // No doomed PUT (neither immediate nor debounced), toggle stays OFF, and
    // the reason is visible under the field.
    await new Promise((r) => setTimeout(r, 400));
    expect(onUpdate).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLInputElement>('#emailEnabled')!.checked).toBe(false);
    expect(screen.getByText('SMTP host is required when email is enabled')).toBeInTheDocument();
    expect(screen.getByText('SMTP username is required when email is enabled')).toBeInTheDocument();
  });

  it('saves a valid config and keeps the enabled toggle on', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const { container } = renderLoaded(onUpdate);
    await screen.findByText('Email Settings');

    fireEvent.change(textInputs(container)[0], { target: { value: 'smtp.example.com' } });
    fireEvent.change(textInputs(container)[1], { target: { value: 'noreply@example.com' } });

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());

    fireEvent.click(container.querySelector<HTMLInputElement>('#emailEnabled')!);
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }))
    );
    expect(container.querySelector<HTMLInputElement>('#emailEnabled')!.checked).toBe(true);
  });

  it('reverts local state to the last saved values when the PUT fails', async () => {
    const onUpdate = vi.fn().mockRejectedValue(
      new Error('Email configuration is incomplete. SMTP host, user, and sender address are required when email is enabled.')
    );
    const { container } = renderLoaded(onUpdate);
    await screen.findByText('Email Settings');

    const hostInput = textInputs(container)[0];
    fireEvent.change(hostInput, { target: { value: 'smtp.example.com' } });

    // The debounced PUT fails: the typed value is rolled back and the server
    // message is shown inline.
    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    await waitFor(() => expect(hostInput).toHaveValue(''));
    expect(
      screen.getByText('Email configuration is incomplete. SMTP host, user, and sender address are required when email is enabled.')
    ).toBeInTheDocument();
  });
});
