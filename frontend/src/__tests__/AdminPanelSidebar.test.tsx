import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, beforeEach } from 'vitest';
import { AdminPanel } from '../../components/admin/AdminPanel';
import { ToastProvider } from '../../contexts/ToastContext';
import type { Settings, User } from '../../../shared/types';

// Bug 041(a): the admin sidebar gets a bottom "more below" fade. It must be
// ALWAYS rendered (class-toggled, not conditionally mounted) so jsdom can
// assert both states.
const currentUser = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'A',
  username: 'a',
  role: 'Admin',
} as unknown as User;

const settings = { features: {} } as unknown as Settings;

const renderPanel = () =>
  render(
    <ToastProvider>
      <AdminPanel
        currentUser={currentUser}
        onLogout={() => {}}
        onDataUpdate={() => {}}
        onAssignDevice={() => {}}
        products={[]}
        categories={[]}
        users={[]}
        tills={[]}
        settings={settings}
        transactions={[] as never[]}
        tabs={[] as never[]}
        stockItems={[] as never[]}
        stockAdjustments={[] as never[]}
        orderActivityLogs={[] as never[]}
        taxRates={[] as never[]}
        assignedTillId={null}
        onSwitchToPos={() => {}}
      />
    </ToastProvider>
  );

const stubScroll = (el: HTMLElement, { scrollTop, clientHeight, scrollHeight }: { scrollTop: number; clientHeight: number; scrollHeight: number }) => {
  Object.defineProperty(el, 'scrollTop', { value: scrollTop, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
};

describe('admin sidebar scroll fade (bug 041)', () => {
  beforeEach(() => {
    // The settings route renders no dashboard KPIs that would need a full
    // Settings fixture; the sidebar itself is what's under test.
    window.location.hash = '#/settings';
    localStorage.clear();
  });

  it('renders the bottom fade by default (content below the fold)', () => {
    renderPanel();
    const fade = screen.getByTestId('sidebar-scroll-fade');
    expect(fade).toBeInTheDocument();
    expect(fade).toHaveClass('pointer-events-none', 'absolute', 'bg-gradient-to-t');
    expect(fade).toHaveClass('opacity-100');
    expect(fade).not.toHaveClass('opacity-0');
  });

  it('hides the fade once the nav is scrolled to the bottom', () => {
    renderPanel();
    const scroller = screen.getByTestId('sidebar-nav-scroll');
    stubScroll(scroller, { scrollTop: 0, clientHeight: 800, scrollHeight: 1600 });

    // Not at the bottom yet: still visible
    fireEvent.scroll(scroller);
    expect(screen.getByTestId('sidebar-scroll-fade')).toHaveClass('opacity-100');

    // Scrolled to the bottom: fade goes to opacity-0 (element stays mounted)
    stubScroll(scroller, { scrollTop: 800, clientHeight: 800, scrollHeight: 1600 });
    fireEvent.scroll(scroller);
    expect(screen.getByTestId('sidebar-scroll-fade')).toHaveClass('opacity-0');
    expect(screen.getByTestId('sidebar-scroll-fade')).not.toHaveClass('opacity-100');
  });
});
