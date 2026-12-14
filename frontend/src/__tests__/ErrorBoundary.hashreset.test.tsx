import React from 'react';
import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import ErrorBoundary from '../../components/ErrorBoundary';

vi.mock('react-i18next', () => ({
  withTranslation: () => (Comp: any) => (props: any) => <Comp {...props} t={(key: string) => key} />,
}));

// Child throws only on first render; after the boundary resets, it renders fine
// (mirrors the real flow: navigation lands on a different, healthy view).
let throwOnce = true;
function CrashesOnce() {
  if (throwOnce) throw new Error('boom');
  return <div>content-back</div>;
}

describe('ErrorBoundary resets on hashchange', () => {
  it('shows fallback after a crash, then recovers on hash navigation', () => {
    throwOnce = true;
    render(
      <ErrorBoundary>
        <CrashesOnce />
      </ErrorBoundary>,
    );
    expect(screen.getByText('errors:boundary.title')).toBeInTheDocument();
    expect(screen.queryByText('content-back')).toBeNull();

    throwOnce = false;
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByText('content-back')).toBeInTheDocument();
    expect(screen.queryByText('errors:boundary.title')).toBeNull();
  });

  it('does not reset when there is no error', () => {
    throwOnce = false;
    render(
      <ErrorBoundary>
        <CrashesOnce />
      </ErrorBoundary>,
    );
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByText('content-back')).toBeInTheDocument();
  });
});
