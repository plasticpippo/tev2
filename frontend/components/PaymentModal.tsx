import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, TaxSettings, Settings, Customer, PaymentDocumentChoice } from '../../shared/types';
import { formatCurrency } from '../utils/formatting';
import { useSessionContext } from '../contexts/SessionContext';
import { roundMoney, addMoney, subtractMoney } from '../utils/money';
import { computeOrderTotals, computePaidTotals } from '../utils/orderTotals';
import { lineTotal, sumItemsTotal, deriveItemCoverage, deriveEqualPartsCoverage } from '../utils/splitPayment';
import { generateIdempotencyKey } from '../utils/idempotency';
import { getCustomers, searchCustomers } from '../services/receiptService';
import { useToast } from '../contexts/ToastContext';

// Passed when the modal is paying a TABLE ORDER (split payments enabled).
// items are the order's remaining (unpaid) lines; onPayOrderItems posts one
// partial payment and resolves to the updated order, or null on failure.
export interface TableOrderPaymentTarget {
  checkId: string;
  items: OrderItem[];
}

// Split-session tabs. 'items' = the legacy table-order tap-lines/custom-amount
// UI; 'parts' = equal parts; 'single' = pay-single-items two-pane; 'cart' =
// the regular whole-cart flow (only reachable when cart partials are on).
type SplitTab = 'parts' | 'single' | 'items' | 'cart';

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  orderItems: OrderItem[];
  taxSettings: TaxSettings;
  settings: Settings | null;
  onConfirmPayment: (
    paymentMethod: string,
    tip: number,
    discount: number,
    discountReason: string,
    idempotencyKey: string,
    issueReceipt?: boolean,
    documentChoice?: PaymentDocumentChoice,
    invoiceCustomerId?: number
  ) => void;
  // Table-order (split-payment) mode. Null/undefined = legacy whole-cart flow.
  tableOrder?: TableOrderPaymentTarget | null;
  onPayOrderItems?: (checkId: string, payload: PayTableOrderPayloadLike) => Promise<TableCheckLike | null>;
  // Regular-cart partial payment: enables the split modes in the cart flow.
  // Resolve true = accepted; the modal keeps the remainder locally and stays
  // open until nothing is left. False = failure, no local state change.
  onConfirmPartialPayment?: (
    paymentMethod: string,
    items: OrderItem[],
    tip: number,
    idempotencyKey: string,
    issueReceipt?: boolean,
    documentChoice?: PaymentDocumentChoice,
    invoiceCustomerId?: number
  ) => Promise<boolean>;
}

// Structural types so the modal doesn't need to import the service module.
interface PayTableOrderPayloadLike {
  items: OrderItem[];
  amount?: number;
  method: string;
  idempotencyKey: string;
  tip?: number;
  issueReceipt?: boolean;
}
interface TableCheckLike {
  id: string;
  items: OrderItem[];
}

// Stable signature of a payment intent: mode + items (sorted by id) + method
// + tip + amount (in cents). Two identical intents → identical signature;
// any change to the intent → a different one.
function intentSignature(
  mode: string,
  items: Array<{ id: number | string; quantity: number }>,
  method: string,
  tip: number,
  amount: number
): string {
  const itemsPart = items.map(i => `${i.id}:${i.quantity}`).sort().join('|');
  return JSON.stringify([mode, itemsPart, method, Math.round(tip * 100), Math.round(amount * 100)]);
}

// Touch POS: use most of the screen on wide displays, sane on mobile.
const MODAL_SHELL = 'bg-slate-800 rounded-lg shadow-xl border border-slate-700 flex flex-col w-full sm:w-[92vw] md:max-w-2xl lg:max-w-4xl max-h-[92vh] overflow-y-auto p-4 sm:p-6';

// Quick cash amounts: the first euro notes that cover the total
// (contract example: €5 → 5/10/20/50). Above the largest note there is no
// covering note — round up to the next €50 instead of showing nothing.
export function quickCashAmounts(total: number): number[] {
  const notes = [5, 10, 20, 50, 100, 200, 500];
  const covering = notes.filter((n) => n >= total - 0.001);
  if (covering.length > 0) return covering.slice(0, 4);
  return [Math.ceil((total - 0.001) / 50) * 50];
}

export const PaymentModal: React.FC<PaymentModalProps> = ({
  isOpen, onClose, orderItems, taxSettings, settings, onConfirmPayment,
  tableOrder, onPayOrderItems, onConfirmPartialPayment,
}) => {
  const { t } = useTranslation('pos');
  const { currentUser } = useSessionContext();
  const isAdmin = currentUser?.role === 'Admin';

  const isTableSplit = !!tableOrder && !!onPayOrderItems;
  // Cart flow gains the split modes only when the parent can settle partials.
  const cartPartialAvailable = !isTableSplit && !!onConfirmPartialPayment;

  // Remaining unpaid lines: the PARENT is authoritative. Cart flow: the parent
  // setOrderItems(remainder)s after each partial payment. Table flow: the cart
  // `orderItems` prop is the SNAPSHOT taken when the check was loaded and is
  // never refreshed (only activeTableCheck is, after each POST /:id/pay) — so
  // the live remaining lines come from the refreshed tableOrder.items
  // (recon RED2: equal-parts paid already-paid lines → 409 ITEM_QUANTITY).
  const remainingItems = isTableSplit && tableOrder ? tableOrder.items : orderItems;

  const [tip, setTip] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [discountReason, setDiscountReason] = useState('');
  const [discountOpen, setDiscountOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  // Offline mode (contract §9): while the device is offline the cart flow is
  // limited to cash/recorded-card walk-in sales, documents are disabled, and
  // table settlement is blocked with explicit messaging. Live-tracked so a
  // mid-payment outage flips the UI without reopening the modal.
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const [documentChoice, setDocumentChoice] = useState<PaymentDocumentChoice>('none');
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
  const isProcessingRef = useRef(false);
  const { addToast } = useToast();
  // P2 success toast, whole-cart flow: onConfirmPayment resolves void
  // regardless of outcome and the parent closes the modal ONLY when the
  // payment truly succeeded — so the isOpen flip is the success signal.
  // Split paths toast inline off their real boolean results instead.
  const paymentInFlightRef = useRef(false);
  const paidAmountRef = useRef(0);
  // Idempotency-key stability: generate the key ONCE per payment intent and
  // reuse it while the intent is unresolved. Regenerating inside the confirm
  // handler (old bug) defeated backend idempotency whenever a response was
  // lost after the server committed — the user-tap retry carried a fresh key
  // and the backend (@@unique([tenantId, idempotencyKey])) never fired →
  // second real charge. Failure (network OR server 4xx) keeps the key: a
  // retry of the identical intent must replay the same key; a changed intent
  // (new signature) naturally gets a new one.
  const paymentKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const getStableKey = (sig: string, items: Array<{ id: number | string; quantity: number }>): string => {
    if (paymentKeyRef.current?.sig === sig) return paymentKeyRef.current.key;
    const key = generateIdempotencyKey(items);
    paymentKeyRef.current = { sig, key };
    return key;
  };

  useEffect(() => {
    if (isOpen) {
      paymentInFlightRef.current = false;
      return;
    }
    if (paymentInFlightRef.current) {
      paymentInFlightRef.current = false;
      // Definitive whole-cart success: the next payment is a new intent.
      paymentKeyRef.current = null;
      addToast(t('payment.paymentReceived', { amount: formatCurrency(paidAmountRef.current) }), 'success');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Manual close (X): an in-flight whole-cart payment that did NOT close the
  // modal was a failure — clear the flag so the close never toasts success.
  const handleClose = () => {
    paymentInFlightRef.current = false;
    onClose();
  };

  // 002: ESC closes the modal (same contract as ui/FormModal) — but never
  // while a payment is in flight (isProcessingRef wraps the whole await, so
  // it also covers the window after the X/ESC would otherwise race the charge).
  // Gated on isOpen: the modal stays mounted while closed and must not swallow
  // ESC meant for another dialog above it.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isProcessingRef.current) return;
      handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, handleClose]);

  // Brief hard lockout after a successful split payment: a double-tap lands
  // while isProcessingRef has already been released and would fire a second
  // part back-to-back.
  const lockoutUntilRef = useRef(0);

  // Split-payment state.
  // items mode (table flow): which lines the tap-selection covers, plus the
  //   custom amount (non-empty input = amount mode).
  // single mode: payingUnits = quantity-1 lines, one entry per tap.
  // parts mode: parts chosen, paidParts = parts settled this session.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [amountInput, setAmountInput] = useState('');
  const [payingUnits, setPayingUnits] = useState<OrderItem[]>([]);
  const [parts, setParts] = useState(2);
  const [paidParts, setPaidParts] = useState(0);
  const [splitTab, setSplitTab] = useState<SplitTab>(isTableSplit ? 'items' : 'cart');
  // P1 cash tendered step (whole-cart flow): open instead of charging the
  // exact total instantly; tendered/change are UI-only — the charge stays due.
  const [cashStepOpen, setCashStepOpen] = useState(false);
  const [tenderedInput, setTenderedInput] = useState('');
  // T2b: armed partial-card confirm — the first press only swaps the label to
  // the exact amount; the second press commits. Cleared on tab switch / modal
  // open / cash detour; the label itself always shows the live amount.
  const [cardConfirmOpen, setCardConfirmOpen] = useState(false);
  // T1: parts actually PAID this modal session (both split success paths
  // increment it). 0 = nothing charged yet — an empty remaining list then
  // means "nothing to pay", never the green fully-paid banner.
  const [partsPaidSession, setPartsPaidSession] = useState(0);

  const allowReceiptFromPaymentModal = settings?.receiptFromPaymentModal?.allowReceiptFromPaymentModal ?? true;
  const receiptIssueDefaultSelected = settings?.receiptFromPaymentModal?.receiptIssueDefaultSelected ?? false;
  const customersEnabled = settings?.features?.customers ?? true;

  useEffect(() => {
    if (isOpen && allowReceiptFromPaymentModal) {
      setDocumentChoice(receiptIssueDefaultSelected ? 'receipt' : 'none');
    } else {
      setDocumentChoice('none');
    }
    setCustomerQuery('');
    setSelectedCustomer(null);
    setCustomerResults([]);
  }, [isOpen, allowReceiptFromPaymentModal, receiptIssueDefaultSelected]);

  // The modal stays mounted (renders null while closed), so tip/discount from
  // the previous order would silently carry over — reset them on every open.
  // Split-payment session state resets too. Discount reopens collapsed
  // (discount is reset to 0, so the auto-expand-if->0 case never fires).
  useEffect(() => {
    if (isOpen) {
      setTip(0);
      setDiscount(0);
      setDiscountReason('');
      // Discount resets to 0 on open, so the section always reopens collapsed
      // (setDiscountOpen(discount > 0) would read the stale previous-order
      // value here — the closure runs before the discount reset lands).
      setDiscountOpen(false);
      setSelectedIds(new Set());
      setAmountInput('');
      setPayingUnits([]);
      setParts(2);
      setPaidParts(0);
      setSplitTab(isTableSplit ? 'items' : 'cart');
      setCashStepOpen(false);
      setTenderedInput('');
      setCardConfirmOpen(false);
      setPartsPaidSession(0);
      // New session (reopened modal / new check): no key carries over.
      paymentKeyRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, tableOrder?.checkId]);

  const invoicesEnabled = settings?.features?.invoices ?? true;
  // customers off → invoice customer is optional (can't search/attach one)
  const invoiceCustomerRequired = documentChoice === 'invoice' && customersEnabled && !selectedCustomer;

  // Load an initial customer list when the invoice option is picked, then search as the user types
  useEffect(() => {
    if (documentChoice !== 'invoice') {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setCustomerSearchLoading(true);
      try {
        const results = customerQuery.trim().length >= 2
          ? await searchCustomers(customerQuery.trim(), 10)
          // The list endpoint answers {customers, pagination}; r.data was always
          // undefined and crashed the modal on customerResults.length.
          : await getCustomers({ page: 1, pageSize: 10 }).then((r) => ((r as any).customers ?? (r as any).data ?? []) as Customer[]);
        if (!cancelled) {
          setCustomerResults(results);
        }
      } catch {
        if (!cancelled) {
          setCustomerResults([]);
        }
      } finally {
        if (!cancelled) {
          setCustomerSearchLoading(false);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [documentChoice, customerQuery]);

  const { subtotal, tax } = useMemo(
    () => computeOrderTotals(isTableSplit ? remainingItems : orderItems, taxSettings),
    [isTableSplit, remainingItems, orderItems, taxSettings]
  );

  if (!isOpen) return null;

  const totalBeforeTip = addMoney(subtotal, tax);
  // Issue 5 parity: the backend stores total = paidSubtotal + paidTax + tip —
  // VAT is recomputed on the DISCOUNTED base, so the payable total is NOT
  // subtotal + tax - discount (overstated by discount × VAT rate in exclusive
  // mode). totalBeforeTip stays undiscounted for the max-discount clamp; the
  // discount row in the summary is informational.
  const paidBeforeTip = computePaidTotals(isTableSplit ? remainingItems : orderItems, taxSettings, discount);
  const finalTotal = roundMoney(Math.max(0, addMoney(paidBeforeTip, tip)));

  // Split-payment derived state.
  const remainingUnits = remainingItems.reduce((n, i) => n + i.quantity, 0);
  // items mode: exact sum of tapped lines, or greedy whole-line coverage under
  //   the typed amount.
  // parts mode: this payment's share of the remaining items.
  // single mode: exact sum of the paying list.
  const selectedList = isTableSplit ? remainingItems.filter(i => selectedIds.has(i.id)) : [];
  const itemsModeTotal = sumItemsTotal(selectedList);
  const parsedAmount = amountInput.trim() === '' ? null : Math.max(0, Number(amountInput.replace(',', '.')) || 0);
  const isAmountMode = parsedAmount !== null && parsedAmount > 0;
  const coverage = isAmountMode ? deriveItemCoverage(remainingItems, parsedAmount!) : { items: selectedList, total: itemsModeTotal };
  const paymentAmount = isAmountMode ? coverage.total : itemsModeTotal;
  const canConfirmSplit = paymentAmount > 0;

  // ponytail: clamp to the remaining units — when fewer units are left than
  // parts, the last unit IS the last part (otherwise parts mode dead-ends).
  const partsLeft = Math.max(1, Math.min(parts - paidParts, remainingUnits));
  const partsCoverage = deriveEqualPartsCoverage(remainingItems, partsLeft);

  // single mode: group the tapped units per item for the right pane.
  const payingGroups: { item: OrderItem; count: number }[] = [];
  {
    const counts = new Map<string, number>();
    for (const u of payingUnits) counts.set(u.id, (counts.get(u.id) || 0) + 1);
    for (const [id, count] of counts) {
      const base = payingUnits.find(u => u.id === id)!;
      payingGroups.push({ item: base, count });
    }
  }

  // T2: partial payments are recorded GROSS — the backend adds per-line VAT on
  // top of the net item sum, exactly how computePaidTotals charges a full cart
  // (discount 0: partials never apply one). Displays/toasts must show that.
  const grossPayable = (items: OrderItem[]): number => computePaidTotals(items, taxSettings, 0);
  // Items of the current split intent: the derived parts share, the tapped
  // units, or the amount-coverage lines.
  const splitIntentItems =
    splitTab === 'parts'
      ? partsCoverage.items
      : splitTab === 'single'
        ? payingUnits
        : coverage.items;
  // The one figure every split-intent site reads (cash due, toasts, confirm
  // label): gross + tip. Recomputing it per-site is how gross/net drift creeps in.
  const intentGrossPlusTip = addMoney(grossPayable(splitIntentItems), tip);

  // Split-session view is the table flow always, or the cart flow once a
  // split mode is picked (the 'cart' tab goes back to the whole-cart view).
  // Offline: walk-in whole-cart sales only (contract §3.1) — split sessions
  // and table settlement are online-only.
  const showSplitSession = !offline && (isTableSplit || (cartPartialAvailable && splitTab !== 'cart'));

  // The partial path (parts/single) charges the current intent's gross + tip —
  // what the backend records and what cash must be collected against. Items
  // mode (table flow) pays directly off its explicit tap selection.
  const usePartial = !offline && (isTableSplit || cartPartialAvailable) && (splitTab === 'parts' || splitTab === 'single');

  const handleDiscountChange = (value: number) => {
    // Validate: discount cannot exceed totalBeforeTip
    const maxDiscount = totalBeforeTip;
    setDiscount(Math.min(Math.max(0, value), maxDiscount));
  };

  const isComplimentary = finalTotal === 0 && discount > 0;

  // P1 cash tendered math — cents-exact through utils/money, never float.
  // T3: every split-session view (parts/single AND the table items mode)
  // collects cash against the intent's gross + tip; the whole-cart flow uses
  // its final total.
  const cashDue = showSplitSession ? intentGrossPlusTip : finalTotal;
  const parsedTendered = tenderedInput.trim() === ''
    ? null
    : roundMoney(Math.max(0, Number(tenderedInput.replace(',', '.')) || 0));
  const changeDue = parsedTendered !== null && parsedTendered >= cashDue
    ? subtractMoney(parsedTendered, cashDue)
    : null;
  // Blocked (tendered < total) until enough is received; a €0 total (e.g.
  // complimentary) needs no tendered amount.
  const canConfirmCash = cashDue === 0 || (parsedTendered !== null && parsedTendered >= cashDue);
  const openCashStep = () => {
    setTenderedInput('');
    // A card confirm armed before the cash detour must not survive it.
    setCardConfirmOpen(false);
    setCashStepOpen(true);
  };

  // T2: EVERY card charge gets a deliberate second click — the first press
  // swaps the label to the exact gross amount; nothing is sent until then.
  const handleCardPress = () => {
    if (!cardConfirmOpen) {
      setCardConfirmOpen(true);
      return;
    }
    setCardConfirmOpen(false);
    handlePayment('Card');
  };

  const toggleItem = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // Every tap on a left-pane line adds ONE unit to the paying list, capped at
  // the line's remaining quantity (no oversubscription → backend stays happy).
  const addPayingUnit = (item: OrderItem) => {
    setPayingUnits(prev => {
      const count = prev.filter(u => u.id === item.id).length;
      if (count >= item.quantity) return prev;
      return [...prev, { ...item, quantity: 1 }];
    });
  };

  const removePayingUnit = (id: string) => {
    setPayingUnits(prev => {
      const idx = prev.map(u => u.id).lastIndexOf(id);
      if (idx === -1) return prev;
      const next = [...prev];
      next.splice(idx, 1);
      return next;
    });
  };

  const handlePayment = async (paymentMethod: string) => {
    if (isProcessingRef.current) return;
    if (Date.now() < lockoutUntilRef.current) return;
    if (invoiceCustomerRequired) return;
    isProcessingRef.current = true;
    setIsProcessing(true);
    try {
      const effectiveChoice = allowReceiptFromPaymentModal ? documentChoice : 'none';
      // Explicit false, not undefined: the table /pay endpoint treats
      // undefined as "issue a receipt", silently burning receipt numbers for
      // payments where the cashier explicitly picked Document = None.
      const issueReceipt = effectiveChoice !== 'none' ? true : false;

      if (usePartial) {
        // parts mode pays the derived share; single mode pays the tapped units.
        const payItems = splitTab === 'parts' ? partsCoverage.items : payingUnits;
        const amount = splitTab === 'parts' ? partsCoverage.total : sumItemsTotal(payingUnits);
        // T2: the toast must state what the backend records — gross + tip —
        // never the net item sum the cashier would under-collect against.
        const displayAmount = intentGrossPlusTip;
        if (amount <= 0 || remainingItems.length === 0) return;
        const idempotencyKey = getStableKey(
          intentSignature(splitTab, payItems, paymentMethod, tip, amount),
          payItems
        );
        let ok = false;
        if (isTableSplit) {
          const result = await onPayOrderItems!(tableOrder!.checkId, {
            items: payItems,
            amount,
            method: paymentMethod,
            idempotencyKey,
            ...(tip > 0 ? { tip } : {}),
            issueReceipt,
          });
          ok = !!result;
        } else {
          ok = await onConfirmPartialPayment!(
            paymentMethod,
            payItems,
            tip,
            idempotencyKey,
            issueReceipt,
            effectiveChoice,
            effectiveChoice === 'invoice' && customersEnabled ? selectedCustomer?.id : undefined
          );
        }
        if (!ok) return; // failure: stay open, no state change
        // Definitive success: the next part is a new intent.
        paymentKeyRef.current = null;
        // Paid lines are dropped when the parent refreshes its items — no
        // local subtraction (double-subtraction bug).
        setPayingUnits([]);
        setTip(0);
        // T6: the document choice is per-part — after one part issued with
        // Documento=Ricevuta the next part must fall back to the tenant
        // default, or every later part silently burns another receipt.
        setDocumentChoice(allowReceiptFromPaymentModal && receiptIssueDefaultSelected ? 'receipt' : 'none');
        // T1: a part actually charged this session (fully-paid banner guard).
        setPartsPaidSession(p => p + 1);
        // Next part starts from the method buttons, not a stale tendered step.
        setCashStepOpen(false);
        if (splitTab === 'parts') setPaidParts(p => p + 1);
        lockoutAfterPayment();
        addToast(t('payment.paymentReceived', { amount: formatCurrency(displayAmount) }), 'success');
        return;
      }

      if (isTableSplit) {
        if (!canConfirmSplit || remainingItems.length === 0) return;
        // One Confirm = one POST /:id/pay for exactly the covered lines.
        const idempotencyKey = getStableKey(
          intentSignature('items', coverage.items, paymentMethod, tip, paymentAmount),
          coverage.items
        );
        const result = await onPayOrderItems!(tableOrder!.checkId, {
          items: coverage.items,
          amount: paymentAmount,
          method: paymentMethod,
          idempotencyKey,
          ...(tip > 0 ? { tip } : {}),
          issueReceipt,
        });
        if (!result) return; // failure: context toasted; stay open to retry
        // Definitive success: the next payment is a new intent.
        paymentKeyRef.current = null;
        // Parent refreshes the check; nothing to subtract locally.
        setSelectedIds(new Set());
        setAmountInput('');
        setTip(0);
        // T6/T1: same per-part resets as the partial path — the document
        // choice falls back to the default and the session paid-counter ticks.
        setDocumentChoice(allowReceiptFromPaymentModal && receiptIssueDefaultSelected ? 'receipt' : 'none');
        setPartsPaidSession(p => p + 1);
        // T3: items-mode cash now detours through the tendered step — close it
        // after success so the next payment starts from the method buttons.
        setCashStepOpen(false);
        setTenderedInput('');
        // T2: same gross + tip as the other split toasts.
        addToast(t('payment.paymentReceived', { amount: formatCurrency(intentGrossPlusTip) }), 'success');
        return;
      }

      const idempotencyKey = getStableKey(
        intentSignature('cart', orderItems, paymentMethod, tip, finalTotal),
        orderItems
      );
      // Success signal: the parent closes the modal only when executePayment
      // succeeded; a failure leaves it open (no toast — see the isOpen effect).
      paidAmountRef.current = finalTotal;
      paymentInFlightRef.current = true;
      await onConfirmPayment(
        paymentMethod,
        tip,
        discount,
        discountReason,
        idempotencyKey,
        issueReceipt,
        effectiveChoice,
        effectiveChoice === 'invoice' && customersEnabled ? selectedCustomer?.id : undefined
      );
    } finally {
      setIsProcessing(false);
      isProcessingRef.current = false;
    }
  };

  const documentOptions: { value: PaymentDocumentChoice; label: string; activeClass: string }[] = [
    { value: 'none', label: t('payment.documentNone'), activeClass: 'bg-slate-600 text-white' },
    { value: 'receipt', label: t('payment.documentReceipt'), activeClass: 'bg-amber-600 text-white' },
    ...(invoicesEnabled ? [{ value: 'invoice' as const, label: t('payment.documentInvoice'), activeClass: 'bg-blue-600 text-white' }] : []),
  ];

  // Offline confirm labels (contract §9): "Sell (offline)" / "Vendi (offline)".
  const cashLabel = offline ? t('offline.sellOffline') : t('payment.payWithCash');
  const cardLabel = offline ? t('offline.sellOffline') : t('payment.payWithCard');
  // Table settlement is online-only (contract §3.1) — offline table flow shows
  // the degraded message instead of the confirm buttons.
  const tableOfflineBlocked = offline && isTableSplit;

  // Hard lockout for 600ms after a successful split payment.
  const lockoutAfterPayment = () => {
    lockoutUntilRef.current = Date.now() + 600;
  };

  // Shared JSX blocks (stateless) reused by the split-session and cart views.
  const tipStepper = (
    <div className="flex items-center gap-3 mb-3">
      <span className="text-slate-400 text-sm">{t('payment.tipAmount')}</span>
      <button onClick={() => setTip(Math.max(0, tip - 1))} className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center hover:bg-slate-600 transition" aria-label={t('payment.decreaseTip')}>-</button>
      <span className="w-16 text-center font-bold text-white">{formatCurrency(tip)}</span>
      {/* 013: tip is money — a held/spammed '+' must not arm an absurd charge; capped at the undiscounted order total. */}
      <button onClick={() => setTip(Math.min(totalBeforeTip, tip + 1))} disabled={tip >= totalBeforeTip} className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center hover:bg-slate-600 transition disabled:opacity-40 disabled:cursor-not-allowed" aria-label={t('payment.increaseTip')}>+</button>
    </div>
  );

  const documentControls = (
    <>
      {allowReceiptFromPaymentModal && (
        <div className="mb-3">
          <label className="block text-slate-300 font-medium mb-2">{t('payment.issueDocument')}</label>
          <div className="flex gap-2" role="group" aria-label={t('payment.issueDocument')}>
            {documentOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setDocumentChoice(option.value)}
                disabled={offline}
                className={`flex-1 min-h-11 py-2 px-2 rounded-md font-semibold text-sm border transition ${
                  offline
                    ? 'bg-slate-900/60 text-slate-500 border-slate-700 cursor-not-allowed'
                    : documentChoice === option.value
                      ? `${option.activeClass} border-transparent`
                      : 'bg-slate-900 text-slate-300 border-slate-600 hover:bg-slate-700'
                }`}
                aria-pressed={documentChoice === option.value}
              >
                {option.label}
              </button>
            ))}
          </div>
          {offline && (
            <p className="text-amber-400 text-xs mt-1" role="alert">{t('offline.documentsOffline')}</p>
          )}
        </div>
      )}
      {allowReceiptFromPaymentModal && invoicesEnabled && documentChoice === 'invoice' && customersEnabled && (
        <div className="mb-3 p-3 bg-slate-900/60 border border-slate-600 rounded-md">
          <label className="block text-slate-300 font-medium mb-2">{t('payment.invoiceCustomer')}</label>
          {selectedCustomer ? (
            <div className="flex items-center justify-between gap-2 p-2 rounded-md bg-slate-800 border border-blue-700/50">
              <div className="min-w-0">
                <p className="text-white font-semibold truncate">{selectedCustomer.name}</p>
                <p className="text-xs text-slate-400 truncate">
                  {[selectedCustomer.vatNumber, selectedCustomer.email, selectedCustomer.city].filter(Boolean).join(' · ') ||
                    t('payment.invoiceCustomerNoDetails')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomer(null)}
                className="text-slate-400 hover:text-white text-xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition"
                aria-label={t('payment.changeCustomer')}
              >
                &times;
              </button>
            </div>
          ) : (
            <>
              <input
                type="text"
                value={customerQuery}
                onChange={(e) => setCustomerQuery(e.target.value)}
                placeholder={t('payment.invoiceCustomerSearchPlaceholder')}
                className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-white text-sm mb-2"
                maxLength={100}
              />
              {customerSearchLoading && <p className="text-xs text-slate-500 mb-1">{t('payment.invoiceCustomerSearching')}</p>}
              {customerResults.length === 0 && !customerSearchLoading && (
                <p className="text-xs text-slate-500">{t('payment.invoiceCustomerNoResults')}</p>
              )}
              <div className="max-h-36 overflow-y-auto">
                {customerResults.map((customer) => (
                  <button
                    key={customer.id}
                    type="button"
                    onClick={() => setSelectedCustomer(customer)}
                    className="w-full text-left px-2 py-3 rounded-md hover:bg-slate-700 text-sm flex justify-between gap-2 items-center min-h-11"
                  >
                    <span className="text-white truncate">{customer.name}</span>
                    <span className="text-xs text-slate-400 truncate flex-shrink-0 max-w-[45%]">
                      {customer.vatNumber || customer.email || customer.phone || ''}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {invoiceCustomerRequired && (
        <p className="text-amber-400 text-xs mb-3" role="alert">{t('payment.invoiceCustomerRequired')}</p>
      )}
    </>
  );

  // P1 amount-received step, shared by the whole-cart footer and the split
  // session's partial cash flow (T2b) — cashDue is per-view above.
  const cashStepUi = (
    <div>
      <label className="block text-slate-400 text-sm mb-1" htmlFor="cash-tendered-input">
        {t('payment.amountReceived')}
      </label>
      <input
        id="cash-tendered-input"
        type="number"
        inputMode="decimal"
        min="0"
        step="0.01"
        autoFocus
        value={tenderedInput}
        onChange={(e) => setTenderedInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && canConfirmCash && !isProcessing) handlePayment('Cash');
        }}
        className="w-full bg-slate-900 p-3 rounded-md border border-slate-700 text-white text-lg mb-2"
        aria-label={t('payment.amountReceived')}
      />
      <div className="flex gap-2 mb-2">
        {quickCashAmounts(cashDue).map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => setTenderedInput(String(a))}
            className="flex-1 min-h-11 font-semibold py-2 px-2 rounded-md bg-slate-700 hover:bg-slate-600 text-white text-sm transition"
            aria-label={`${t('payment.amountReceived')} ${a}`}
          >
            {a}
          </button>
        ))}
        {/* 008: tender exactly what is due — no keyboard detour, no change */}
        <button
          type="button"
          onClick={() => setTenderedInput(String(cashDue))}
          className="flex-1 min-h-11 font-semibold py-2 px-2 rounded-md bg-slate-700 hover:bg-slate-600 text-white text-sm transition"
          aria-label={t('payment.exactAmount')}
        >
          {t('payment.exactAmount')}
        </button>
      </div>
      {changeDue !== null ? (
        <div className={`flex justify-between mb-2 ${changeDue > 0 ? 'text-2xl font-bold text-amber-300' : ''}`}>
          <span className={changeDue > 0 ? 'text-amber-300' : 'text-slate-400'}>
            {changeDue > 0 ? t('payment.changeDue') : t('payment.noChange')}
          </span>
          {changeDue > 0 && (
            <span className="font-bold text-amber-300">{formatCurrency(changeDue)}</span>
          )}
        </div>
      ) : parsedTendered !== null ? (
        <p className="text-amber-400 text-xs mb-2" role="alert">
          {t('payment.tenderedShort', { due: formatCurrency(cashDue) })}
        </p>
      ) : null}
      <div className="flex gap-3">
        <button
          onClick={() => handlePayment('Cash')}
          disabled={!canConfirmCash || isProcessing}
          aria-label={t('payment.payWithCash')}
          className={`flex-1 ${!canConfirmCash || isProcessing ? 'bg-gray-500 cursor-not-allowed' : 'bg-green-600 hover:bg-green-500'} text-white font-bold py-4 text-lg rounded-md transition min-h-11`}
        >
          {isProcessing ? t('payment.processingShort') : cashLabel}
        </button>
        <button
          type="button"
          onClick={() => setCashStepOpen(false)}
          aria-label={t('payment.cashBack')}
          className="px-4 bg-slate-700 hover:bg-slate-600 text-white font-bold text-lg rounded-md transition min-h-11"
        >
          ✕
        </button>
      </div>
    </div>
  );

  const switcherTabs: { id: SplitTab; label: string }[] = [
    { id: 'parts', label: t('payment.split.equalParts') },
    { id: 'single', label: t('payment.split.paySingleItems') },
    // Table flow keeps its legacy tap-lines/custom-amount UI as the third
    // mode; the cart flow offers 'Cart' to go back to the whole payment.
    ...(isTableSplit
      ? [{ id: 'items' as const, label: t('payment.split.customAmount') }]
      : [{ id: 'cart' as const, label: t('payment.split.cart') }]),
  ];

  const renderSwitcher = () => (
    <div className="flex-shrink-0 mb-3" role="group" aria-label={t('payment.split.mode')}>
      <p className="text-slate-400 text-sm mb-1">{t('payment.split.mode')}</p>
      <div className="flex gap-2">
        {switcherTabs.map((tb) => (
          <button
            key={tb.id}
            type="button"
            onClick={() => {
              setSplitTab(tb.id);
              // New intent shape: an armed card confirm / open tender step
              // must not carry into it.
              setCardConfirmOpen(false);
              setCashStepOpen(false);
            }}
            aria-pressed={splitTab === tb.id}
            className={`flex-1 min-h-11 py-2 px-2 rounded-md font-semibold text-sm border transition ${
              splitTab === tb.id
                ? 'bg-amber-600 text-white border-transparent'
                : 'bg-slate-900 text-slate-300 border-slate-600 hover:bg-slate-700'
            }`}
          >
            {tb.label}
          </button>
        ))}
      </div>
    </div>
  );

  // ------------------------------------------------------------------
  // Split-payment session: equal parts, single items, or (table flow)
  // the legacy tap-lines/custom-amount mode.
  // ------------------------------------------------------------------
  if (showSplitSession) {
    // T1: fullyPaid requires a part actually paid THIS session — an empty
    // remaining list without one is "nothing to pay" (unsaved cart or an
    // items desync), never the green success banner.
    const fullyPaid = remainingItems.length === 0 && partsPaidSession > 0;
    const nothingToPay = remainingItems.length === 0 && partsPaidSession === 0;
    // T2: what is still owed is the GROSS remainder, like the full-payment total.
    const outstanding = grossPayable(remainingItems);
    const thisPayment = intentGrossPlusTip;
    const canConfirm = fullyPaid
      ? false
      : splitTab === 'parts'
        ? partsCoverage.total > 0
        : splitTab === 'single'
          ? payingUnits.length > 0
          : canConfirmSplit;
    const paidLabel = isTableSplit ? t('payment.split.fullyPaid') : t('payment.split.allPaid');

    return (
      <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4">
        <div className={`${MODAL_SHELL} max-h-[92vh]`}>
          <div className="flex justify-between items-center mb-3 flex-shrink-0">
            <h2 className="text-2xl font-bold text-amber-400">{t('payment.split.title')}</h2>
            <button onClick={handleClose} className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition" aria-label={t('payment.close')}>&times;</button>
          </div>

          {!fullyPaid && !nothingToPay && renderSwitcher()}

          <div className="flex-grow min-h-0 overflow-y-auto pb-4 modal-scroll-content">
            {fullyPaid ? (
              <p className="text-green-400 text-center font-semibold py-8 text-lg">
                {paidLabel}
              </p>
            ) : nothingToPay ? (
              <div className="text-center py-8">
                <p className="text-slate-300 text-lg font-semibold">{t('payment.split.nothingToPay')}</p>
                {orderItems.length > 0 && (
                  <p className="text-slate-400 text-sm mt-2">{t('payment.split.saveFirst')}</p>
                )}
              </div>
            ) : (
              <>
                <div className="mb-3 p-2 bg-slate-900/60 rounded-md flex justify-between text-sm">
                  <span className="text-slate-400">{t('payment.split.outstanding')}</span>
                  <span className="font-bold text-white">{formatCurrency(outstanding)}</span>
                </div>

                {splitTab === 'parts' && (
                  <div className="mb-4">
                    <label className="block text-slate-300 text-sm mb-2">{t('payment.split.parts')}</label>
                    <div className="flex items-center gap-2 flex-wrap">
                      {/* T3: never offer more parts than there are payable units */}
                      {[2, 3, 4].filter((n) => n <= remainingUnits).map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setParts(n)}
                          aria-pressed={parts === n}
                          className={`min-h-11 min-w-11 px-3 rounded-md font-bold border transition ${
                            parts === n
                              ? 'bg-amber-600 text-white border-transparent'
                              : 'bg-slate-900 text-slate-300 border-slate-600 hover:bg-slate-700'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setParts(p => Math.max(2, p - 1))}
                        disabled={parts <= 2}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center hover:bg-slate-600 transition disabled:opacity-40 disabled:cursor-not-allowed"
                        aria-label={t('payment.split.parts')}
                      >
                        -
                      </button>
                      <span className="w-16 text-center font-bold text-white">{parts} {t('payment.split.partsUnit')}</span>
                      <button
                        type="button"
                        onClick={() => setParts(p => Math.min(12, p + 1))}
                        disabled={parts >= Math.min(12, remainingUnits)}
                        className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex items-center justify-center hover:bg-slate-600 transition disabled:opacity-40 disabled:cursor-not-allowed"
                        aria-label={t('payment.split.parts')}
                      >
                        +
                      </button>
                    </div>
                    {remainingUnits < parts && (
                      <p className="text-xs text-amber-400 mt-1">{t('payment.split.partsCappedHint', { count: remainingUnits })}</p>
                    )}
                    <p className="text-sm text-amber-300 mt-2">
                      {/* T3: honest copy + the GROSS per-part amount */}
                      {t('payment.split.equalPartsHint', {
                        amount: formatCurrency(grossPayable(partsCoverage.items)),
                        remainingPayments: partsLeft,
                      })}
                    </p>
                  </div>
                )}

                {splitTab === 'single' && (
                  <div>
                    <p className="text-slate-400 text-sm mb-2">{t('payment.split.payItemsHint')}</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* LEFT: whole remaining cart — every tap adds ONE unit */}
                      <div>
                        <p className="text-slate-300 font-semibold mb-2">{t('payment.split.cart')}</p>
                        <div className="space-y-2">
                          {remainingItems.map(item => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => addPayingUnit(item)}
                              className="w-full min-h-11 flex justify-between items-center gap-2 p-3 rounded-md border bg-slate-900 border-slate-700 hover:border-amber-500 text-left transition"
                            >
                              <span className="text-white truncate">{item.quantity} × {item.name}</span>
                              {item.quantity > 1 && (
                                <span className="text-xs bg-slate-700 text-slate-300 rounded px-1.5 py-0.5 flex-shrink-0">
                                  1 × {formatCurrency(item.price)}
                                </span>
                              )}
                              <span className="font-semibold text-slate-300 ml-auto flex-shrink-0">{formatCurrency(lineTotal(item))}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      {/* RIGHT: paying-now list; tap an entry to remove one unit */}
                      <div>
                        <div className="flex justify-between items-center mb-2 gap-2">
                          <p className="text-slate-300 font-semibold">{t('payment.split.paying')}</p>
                          {payingUnits.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setPayingUnits([])}
                              className="min-h-11 px-3 rounded-md bg-slate-700 hover:bg-slate-600 text-slate-200 text-sm font-semibold transition"
                            >
                              {t('payment.split.clearSelection')}
                            </button>
                          )}
                        </div>
                        {payingGroups.length === 0 ? (
                          <p className="text-slate-500 text-sm py-4 text-center">—</p>
                        ) : (
                          <div className="space-y-2">
                            {payingGroups.map(g => (
                              <button
                                key={g.item.id}
                                type="button"
                                onClick={() => removePayingUnit(g.item.id)}
                                aria-label={`${t('payment.split.removeItem')}: ${g.item.name}`}
                                className="w-full min-h-11 flex justify-between items-center gap-2 p-3 rounded-md border bg-amber-700/40 border-amber-500 text-left transition"
                              >
                                <span className="text-white truncate">{g.count} × {g.item.name}</span>
                                <span className="font-semibold text-slate-200 flex-shrink-0 flex items-center gap-2">
                                  {formatCurrency(lineTotal({ ...g.item, quantity: g.count }))}
                                  {/* Visible remove affordance (row-tap also removes) */}
                                  <span className="w-11 h-11 min-h-11 min-w-11 -mr-1 flex items-center justify-center text-xl font-bold text-amber-200" aria-hidden="true">✕</span>
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {splitTab === 'items' && (
                  <>
                    {/* Item tap-selection */}
                    <p className="text-slate-400 text-sm mb-2">{t('payment.split.selectItems')}</p>
                    <div className="space-y-2 mb-4">
                      {remainingItems.map(item => {
                        const lt = lineTotal(item);
                        const selected = selectedIds.has(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => toggleItem(item.id)}
                            aria-pressed={selected}
                            className={`w-full flex justify-between items-center p-3 rounded-md border text-left transition min-h-11 ${
                              selected
                                ? 'bg-amber-700/40 border-amber-500'
                                : 'bg-slate-900 border-slate-700 hover:border-slate-500'
                            }`}
                          >
                            <span className="text-white truncate">
                              {selected ? '✓ ' : ''}{item.name} × {item.quantity}
                            </span>
                            <span className="font-semibold text-slate-300 ml-2 flex-shrink-0">{formatCurrency(lt)}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Custom amount → amount mode with live item coverage */}
                    <label className="block text-slate-400 text-sm mb-1">{t('payment.split.customAmount')}</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={amountInput}
                      onChange={e => setAmountInput(e.target.value)}
                      placeholder={t('payment.split.customAmountPlaceholder')}
                      className="w-full bg-slate-900 p-3 rounded-md border border-slate-700 text-white text-lg mb-2"
                      aria-label={t('payment.split.customAmount')}
                    />
                    {isAmountMode && (
                      <p className="text-xs text-slate-400 mb-4">
                        {coverage.items.length > 0
                          ? t('payment.split.coversItems', {
                              amount: amountInput,
                              count: coverage.items.length,
                              items: coverage.items.map(i => `${i.name} × ${i.quantity}`).join(', '),
                            })
                          : t('payment.split.coversNothing')}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </div>

          <div className="pt-4 border-t border-slate-700 flex-shrink-0 bg-slate-800">
            <div className="flex justify-between text-slate-300 mb-1">
              <span>{t('payment.split.thisPayment')}</span>
              <span className="text-xl font-bold text-green-400">{formatCurrency(thisPayment)}</span>
            </div>
            {tipStepper}
            {documentControls}
            {fullyPaid ? (
              <button
                onClick={onClose}
                className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-4 text-lg rounded-md transition min-h-11"
              >
                {t('payment.split.done')}
              </button>
            ) : nothingToPay ? (
              <button
                onClick={onClose}
                className="w-full bg-slate-600 hover:bg-slate-500 text-white font-bold py-4 text-lg rounded-md transition min-h-11"
              >
                {t('payment.split.done')}
              </button>
            ) : cashStepOpen ? (
              cashStepUi
            ) : (
              <div className="flex gap-3">
                <button
                  onClick={openCashStep}
                  disabled={isProcessing || !canConfirm}
                  className={`flex-1 ${isProcessing || !canConfirm ? 'bg-gray-500 cursor-not-allowed' : 'bg-green-600 hover:bg-green-500'} text-white font-bold py-4 text-lg rounded-md transition min-h-11`}
                >
                  {isProcessing ? t('payment.processingShort') : t('payment.payWithCash')}
                </button>
                <button
                  onClick={handleCardPress}
                  disabled={isProcessing || !canConfirm}
                  className={`flex-1 ${isProcessing || !canConfirm ? 'bg-gray-500 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-500'} text-white font-bold py-4 text-lg rounded-md transition min-h-11`}
                >
                  {isProcessing ? (
                    t('payment.processingShort')
                  ) : cardConfirmOpen ? (
                    t('payment.confirmAmount', { amount: formatCurrency(thisPayment) })
                  ) : (
                    t('payment.payWithCard')
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4">
      <div className={`${MODAL_SHELL} max-h-[92vh]`}>
        <div className="flex justify-between items-center mb-4 flex-shrink-0">
          <h2 className="text-2xl font-bold text-amber-400">{t('payment.title')}</h2>
          <button onClick={handleClose} className="text-slate-400 hover:text-white text-3xl w-11 h-11 min-h-11 min-w-11 flex items-center justify-center rounded-full hover:bg-slate-700 transition" aria-label={t('payment.close')}>&times;</button>
        </div>

        {cartPartialAvailable && !offline && renderSwitcher()}

        <div className="flex-grow min-h-0 overflow-y-auto pb-4 modal-scroll-content">
          <div className="md:grid md:grid-cols-2 md:gap-6">
            {/* Left column: discount (admin, collapsed by default) + tip */}
            <div>
              {isAdmin && (
                <div className="mb-4">
                  <button
                    type="button"
                    onClick={() => setDiscountOpen(o => !o)}
                    aria-expanded={discountOpen}
                    aria-label={t('payment.discount')}
                    className="w-full min-h-11 flex items-center justify-between gap-2 px-3 py-2 bg-purple-900/30 border border-purple-700/50 rounded-md text-purple-300 font-semibold hover:bg-purple-900/50 transition"
                  >
                    <span>{discountOpen ? '▾' : '▸'} {t('payment.discount')}</span>
                    {/* Badge when collapsed: see the amount without expanding */}
                    {discount > 0 && !discountOpen && (
                      <span className="bg-purple-600 text-white text-xs px-2 py-1 rounded">{formatCurrency(discount)}</span>
                    )}
                  </button>
                  {discountOpen && (
                    <div className="p-3 bg-purple-900/30 border border-purple-700/50 rounded-md mt-1">
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-purple-300 font-semibold text-sm">{t('payment.discountAmount')}</span>
                        {isComplimentary && (
                          <span className="bg-purple-600 text-white text-xs px-2 py-1 rounded">
                            {t('payment.complimentary')}
                          </span>
                        )}
                      </div>
                      <div className="mb-2">
                        <div className="flex items-center gap-3">
                          <button
                            onClick={() => handleDiscountChange(discount - 1)}
                            className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center hover:bg-slate-600 transition"
                            aria-label={t('payment.decreaseDiscount')}
                          >
                            -
                          </button>
                          <span className="w-20 text-center font-bold text-lg text-white">{formatCurrency(discount)}</span>
                          <button
                            onClick={() => handleDiscountChange(discount + 1)}
                            className="w-11 h-11 min-h-11 min-w-11 bg-slate-700 rounded-full text-lg font-bold flex-shrink-0 flex items-center justify-center hover:bg-slate-600 transition"
                            aria-label={t('payment.increaseDiscount')}
                          >
                            +
                          </button>
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          {t('payment.maxDiscount', { max: formatCurrency(totalBeforeTip) })}
                        </p>
                      </div>
                      {/* Quick Add Buttons */}
                      <div className="mb-2">
                        <label className="block text-slate-400 text-sm mb-1">{t('payment.quickAdd')}</label>
                        <div className="flex gap-2">
                          {[10, 20, 50].map((amount) => {
                            const wouldExceed = addMoney(discount, amount) > totalBeforeTip;
                            return (
                              <button
                                key={amount}
                                onClick={() => handleDiscountChange(discount + amount)}
                                disabled={wouldExceed}
                                aria-disabled={wouldExceed}
                                title={wouldExceed ? t('payment.maxDiscount', { max: formatCurrency(totalBeforeTip) }) : undefined}
                                className={`flex-1 min-h-11 font-semibold py-2 px-3 rounded-md transition text-sm ${
                                  wouldExceed
                                    ? 'bg-purple-900/40 text-purple-300/50 cursor-not-allowed'
                                    : 'bg-purple-700 hover:bg-purple-600 text-white'
                                }`}
                                aria-label={t('payment.quickAdd') + ` ${amount}`}
                              >
                                {amount}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div>
                        <label className="block text-slate-400 text-sm mb-1">{t('payment.discountReason')}</label>
                        <input
                          type="text"
                          value={discountReason}
                          onChange={(e) => setDiscountReason(e.target.value)}
                          placeholder={t('payment.discountReasonPlaceholder')}
                          className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-white text-sm"
                          maxLength={200}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="mb-4">
                <label className="sr-only">{t('payment.tipAmount')}</label>
                {tipStepper}
              </div>
            </div>

            {/* Right column: totals */}
            <div>
              <div className="border-t border-slate-700 pt-4 md:border-t-0">
                {/* ponytail: totals always show the parent's full cart — after a
                    partial payment the provider is authoritative for the rest */}
                <div className="flex justify-between text-slate-300"><span>{t('cart.subtotal')}</span><span>{formatCurrency(subtotal)}</span></div>
                <div className="flex justify-between text-slate-300"><span>{t('cart.tax')}</span><span>{formatCurrency(tax)}</span></div>
                {discount > 0 && (
                  <div className="flex justify-between text-purple-400"><span>{t('payment.discount')}</span><span>-{formatCurrency(discount)}</span></div>
                )}
                <div className="flex justify-between text-slate-300"><span>{t('cart.tip')}</span><span>{formatCurrency(tip)}</span></div>
                <div className="flex justify-between text-2xl font-bold mt-2 text-green-400">
                  <span>{t('payment.finalTotal')}</span>
                  <span>{formatCurrency(finalTotal)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-700 flex-shrink-0 bg-slate-800">
          {tableOfflineBlocked && (
            <p className="text-amber-400 text-sm mb-3" role="alert">{t('offline.connectionRequiredToSettle')}</p>
          )}
          {!tableOfflineBlocked && documentControls}
          {!tableOfflineBlocked && (cashStepOpen ? cashStepUi : (
          <div className="flex gap-3">
            <button
              onClick={openCashStep}
              disabled={isProcessing || invoiceCustomerRequired}
              className={`flex-1 ${isProcessing || invoiceCustomerRequired ? 'bg-gray-500 cursor-not-allowed' : 'bg-green-600 hover:bg-green-500'} text-white font-bold py-4 text-lg rounded-md transition flex items-center justify-center gap-2 min-h-11`}
            >
              {isProcessing && (
                <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
              )}
              {isProcessing ? (documentChoice !== 'none' && !offline ? t('payment.processingWithDocument') : t('payment.processingShort')) : cashLabel}
            </button>
            <button
              onClick={handleCardPress}
              disabled={isProcessing || invoiceCustomerRequired}
              className={`flex-1 ${isProcessing || invoiceCustomerRequired ? 'bg-gray-500 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-500'} text-white font-bold py-4 text-lg rounded-md transition flex items-center justify-center gap-2 min-h-11`}
            >
              {isProcessing && (
                <svg className="animate-spin h-5 w-5" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
              )}
              {isProcessing ? (documentChoice !== 'none' && !offline ? t('payment.processingWithDocument') : t('payment.processingShort')) : cardConfirmOpen ? t('payment.confirmAmount', { amount: formatCurrency(finalTotal) }) : cardLabel}
            </button>
          </div>
          ))}
        </div>
      </div>
    </div>
  );
};
