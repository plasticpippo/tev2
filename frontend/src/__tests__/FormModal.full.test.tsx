import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FormModal } from '../../components/ui/FormModal';

describe('FormModal maxWidth="full"', () => {
  it('fills the overlay: full width/height, no rounding, no max-height cap', () => {
    const { container } = render(
      <FormModal title="Full" onClose={() => {}} maxWidth="full" hideSubmit>
        <p>content</p>
      </FormModal>
    );
    const form = container.querySelector('form') as HTMLElement;
    expect(form).toHaveClass('max-w-none', 'w-full', 'h-full');
    expect(form).not.toHaveClass('rounded-lg');
    expect(form).not.toHaveClass('max-h-[90vh]');
    // Escape/overlay close stay available: the fixed overlay is untouched
    expect(container.firstElementChild).toHaveClass('fixed', 'inset-0');
  });

  it('keeps the other width variants unchanged', () => {
    const { container } = render(
      <FormModal title="Md" onClose={() => {}}>
        <p>content</p>
      </FormModal>
    );
    expect(container.querySelector('form')).toHaveClass('max-w-md', 'max-h-[90vh]', 'rounded-lg');
  });
});
