import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { FormModal } from '../../components/ui/FormModal';
import { FormField } from '../../components/ui/FormField';
import { PageHeader } from '../../components/ui/PageHeader';
import { EmptyState } from '../../components/ui/EmptyState';
import { AdminTabs } from '../../components/ui/AdminTabs';
import { DataTable, type Column } from '../../components/ui/DataTable';

describe('FormModal', () => {
  const renderModal = (props: Partial<React.ComponentProps<typeof FormModal>> = {}) =>
    render(
      <FormModal title="Test Modal" onClose={() => {}} {...props}>
        <FormField label="Name" htmlFor="nm" error={undefined}>
          <input id="nm" />
        </FormField>
      </FormModal>
    );

  it('renders the title and default footer buttons', () => {
    renderModal();
    expect(screen.getByRole('dialog', { name: 'Test Modal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument();
  });

  it('closes on Escape when not submitting', () => {
    const onClose = vi.fn();
    renderModal({ onClose });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on Escape while submitting', () => {
    const onClose = vi.fn();
    renderModal({ onClose, submitting: true });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on overlay click when not submitting', () => {
    const onClose = vi.fn();
    const { container } = renderModal({ onClose });
    fireEvent.click(container.firstElementChild as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables footer buttons while submitting and shows saving label', () => {
    renderModal({ submitting: true });
    const save = screen.getByRole('button', { name: /saving/i });
    expect(save).toBeDisabled();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeDisabled();
  });

  it('hides the default footer with hideSubmit', () => {
    renderModal({ hideSubmit: true });
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });

  it('renders a custom footer when provided', () => {
    renderModal({ footer: <button type="button">Custom</button> });
    expect(screen.getByRole('button', { name: 'Custom' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });
});

describe('FormField', () => {
  it('renders label and children without error', () => {
    render(
      <FormField label="Till name" htmlFor="till">
        <input id="till" />
      </FormField>
    );
    expect(screen.getByLabelText('Till name')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders the error message with role=alert', () => {
    render(
      <FormField label="Till name" htmlFor="till" error="Required">
        <input id="till" />
      </FormField>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
  });
});

describe('PageHeader', () => {
  it('renders title, description, actions and children', () => {
    render(
      <PageHeader
        title="Products"
        description="Manage catalog"
        actions={<button>Add</button>}
      >
        <div data-testid="tabs-slot" />
      </PageHeader>
    );
    expect(screen.getByRole('heading', { name: 'Products' })).toBeInTheDocument();
    expect(screen.getByText('Manage catalog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect(screen.getByTestId('tabs-slot')).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('renders message and optional action', () => {
    render(<EmptyState message="No items yet" action={<button>Create</button>} />);
    expect(screen.getByText('No items yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });
});

describe('AdminTabs', () => {
  it('renders NavLinks with active styling', () => {
    render(
      <MemoryRouter initialEntries={['/analytics']}>
        <AdminTabs
          tabs={[
            { to: '/analytics', label: 'Sales', end: true },
            { to: '/analytics/profit', label: 'Profit' },
          ]}
        />
      </MemoryRouter>
    );
    const sales = screen.getByRole('tab', { name: 'Sales' });
    const profit = screen.getByRole('tab', { name: 'Profit' });
    expect(sales.className).toContain('border-amber-500');
    expect(profit.className).toContain('border-transparent');
  });
});

interface TestRow {
  id: number;
  name: string;
  role: string;
}

describe('DataTable', () => {
  const columns: Column<TestRow>[] = [
    { key: 'name', header: 'Name', render: (r) => r.name, mobileLabel: 'Name' },
    { key: 'role', header: 'Role', render: (r) => r.role, hideOnMobile: true },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => <button aria-label={`edit-${r.id}`}>Edit</button>,
    },
  ];
  const rows: TestRow[] = [
    { id: 1, name: 'Alice', role: 'Admin' },
    { id: 2, name: 'Bob', role: 'Cashier' },
  ];

  it('renders loading shimmer rows', () => {
    const { container } = render(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} loading />);
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(5);
  });

  it('renders the empty state when there are no rows', () => {
    render(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} emptyMessage="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('renders all rows and cells in table form on desktop markup', () => {
    render(<DataTable columns={columns} rows={rows} rowKey={(r) => r.id} />);
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
    // rows render in both desktop table and mobile cards; assert on multiplicity
    expect(screen.getAllByText('Alice')).toHaveLength(2);
    expect(screen.getAllByText('Bob')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'edit-1' })).toHaveLength(2); // desktop + mobile card
  });

  it('renders mobile cards that exclude hideOnMobile columns', () => {
    const { container } = render(<DataTable columns={columns} rows={rows} rowKey={(r) => r.id} />);
    // both desktop table and mobile cards exist in the DOM; visibility is CSS-driven
    const mobileCards = container.querySelectorAll('.md\\:hidden .bg-slate-800');
    expect(mobileCards).toHaveLength(2);
    expect(mobileCards[0].textContent).toContain('Alice');
    expect(mobileCards[0].textContent).not.toContain('Admin');
  });
});
