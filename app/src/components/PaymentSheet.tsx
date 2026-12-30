interface PaymentSheetProps {
  title: string;
  description: string;
  cost: string;
  confirmLabel: string;
  cancelLabel: string;
  isProcessing: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function PaymentSheet({
  title,
  description,
  cost,
  confirmLabel,
  cancelLabel,
  isProcessing,
  error,
  onConfirm,
  onCancel,
}: PaymentSheetProps) {
  return (
    <div className="sheet-backdrop">
      <div role="dialog" aria-modal="true" aria-label={title} className="sheet">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="mb-1.5 text-2xl font-bold tracking-tight">{title}</h2>
            <p className="text-[15px] leading-snug text-ink-soft">{description}</p>
          </div>
          <strong className="text-[28px] leading-none">{cost}</strong>
        </div>

        {error && <p role="alert" className="text-sm font-medium text-accent">{error}</p>}

        <div className="grid grid-cols-2 gap-3">
          <button onClick={onCancel} disabled={isProcessing} className="key h-[60px] bg-tile text-[17px] text-ink">
            {cancelLabel}
          </button>
          <button onClick={onConfirm} disabled={isProcessing} className="key h-[60px] bg-primary text-[17px] text-white">
            {isProcessing ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
