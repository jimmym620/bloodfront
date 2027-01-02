// Reusable editor form controls: scrubbable number fields with undo groups,
// sliders with undo groups, text/select/checkbox fields, and accessible modal dialogs.

import { el } from './dom';
import { dragDeltaValue, formatNumber, type NumberConstraints, parseNumber, stepNumber } from './logic';

export interface UndoHooks {
  beginGroup(label: string): void;
  endGroup(): void;
  cancelGroup(): void;
}

export interface NumberFieldOptions extends NumberConstraints {
  id: string;
  label: string;
  value: number;
  unit?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  undo?: UndoHooks;
  undoLabel?: string;
  onChange: (value: number) => void;
}

export interface NumberFieldHandle {
  root: HTMLElement;
  input: HTMLInputElement;
  setValue(value: number): void;
  setError(message: string | null): void;
}

/**
 * Number field with:
 * - horizontal drag on the label to scrub (wrapped in `beginGroup`/`endGroup`, Escape cancels)
 * - ArrowUp/ArrowDown stepping (Shift for 10x)
 * - Enter and blur commit, Escape reverts
 */
export function createNumberField(opts: NumberFieldOptions): NumberFieldHandle {
  let committed = opts.value;
  const constraints: NumberConstraints = {
    min: opts.min,
    max: opts.max,
    step: opts.step ?? 1,
    integer: opts.integer,
  };

  const root = el('div', 'bfe-field');
  const label = el('label', 'bfe-field-label bfe-scrub-label', {
    for: opts.id,
    title: 'Drag sideways to adjust, or click the field to type',
  });
  const labelText = el('span', 'bfe-field-label-text');
  labelText.textContent = opts.label;
  label.appendChild(labelText);

  const wrap = el('div', 'bfe-input-unit-wrap');
  if (opts.disabled) wrap.classList.add('bfe-disabled');
  if (opts.error) wrap.classList.add('bfe-error');

  const input = el('input', undefined, {
    id: opts.id,
    type: 'text',
    inputmode: opts.integer ? 'numeric' : 'decimal',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  input.value = formatNumber(committed, constraints.step);
  if (opts.disabled) input.disabled = true;
  wrap.appendChild(input);

  if (opts.unit) {
    const unitEl = el('span', 'bfe-input-unit');
    unitEl.textContent = opts.unit;
    wrap.appendChild(unitEl);
  }

  const errorEl = el('div', 'bfe-field-error');
  errorEl.textContent = opts.error ?? '';
  if (!opts.error) errorEl.classList.add('bfe-hidden');

  root.append(label, wrap);
  if (opts.hint) {
    const hintEl = el('p', 'bfe-field-hint');
    hintEl.textContent = opts.hint;
    root.appendChild(hintEl);
  }
  root.appendChild(errorEl);

  const commitText = () => {
    const parsed = parseNumber(input.value, constraints);
    if (parsed === null) {
      input.value = formatNumber(committed, constraints.step);
      return;
    }
    if (parsed !== committed) {
      committed = parsed;
      opts.onChange(parsed);
    }
    input.value = formatNumber(committed, constraints.step);
  };

  input.addEventListener('blur', commitText);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitText();
      input.select();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      input.value = formatNumber(committed, constraints.step);
      input.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const base = parseNumber(input.value, constraints) ?? committed;
      const next = stepNumber(base, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey, constraints);
      committed = next;
      input.value = formatNumber(next, constraints.step);
      opts.onChange(next);
    }
  });

  // Label horizontal drag scrub
  label.addEventListener('pointerdown', (e) => {
    if (opts.disabled || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startVal = committed;
    let dragging = false;
    let lastVal = startVal;
    const pointerId = e.pointerId;
    if (label.setPointerCapture) label.setPointerCapture(pointerId);

    const onMove = (me: PointerEvent) => {
      const dx = me.clientX - startX;
      if (!dragging && Math.abs(dx) < 3) return;
      if (!dragging) {
        dragging = true;
        opts.undo?.beginGroup(opts.undoLabel ?? `Change ${opts.label}`);
      }
      const next = dragDeltaValue(startVal, dx, me.shiftKey, constraints);
      if (next !== lastVal) {
        lastVal = next;
        committed = next;
        input.value = formatNumber(next, constraints.step);
        opts.onChange(next);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      if (label.releasePointerCapture && label.hasPointerCapture?.(pointerId)) {
        label.releasePointerCapture(pointerId);
      }
    };

    const onUp = () => {
      cleanup();
      if (dragging) {
        opts.undo?.endGroup();
      } else {
        input.focus();
        input.select();
      }
    };

    const onCancel = () => {
      cleanup();
      if (dragging) {
        committed = startVal;
        input.value = formatNumber(startVal, constraints.step);
        opts.undo?.cancelGroup();
      }
    };

    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === 'Escape' && dragging) {
        ke.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  });

  return {
    root,
    input,
    setValue(value: number) {
      committed = value;
      if (document.activeElement !== input) {
        input.value = formatNumber(value, constraints.step);
      }
    },
    setError(message: string | null) {
      wrap.classList.toggle('bfe-error', Boolean(message));
      errorEl.textContent = message ?? '';
      errorEl.classList.toggle('bfe-hidden', !message);
    },
  };
}

export interface RangeFieldOptions {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  formatValue: (v: number) => string;
  disabled?: boolean;
  undo?: UndoHooks;
  undoLabel?: string;
  onChange: (v: number) => void;
}

export function createRangeField(opts: RangeFieldOptions): {
  root: HTMLElement;
  input: HTMLInputElement;
  setValue(v: number): void;
} {
  const root = el('div', 'bfe-field');
  const label = el('label', 'bfe-field-label', { for: opts.id });
  const text = el('span', 'bfe-field-label-text');
  text.textContent = opts.label;
  const readout = el('span', 'bfe-field-value');
  readout.textContent = opts.formatValue(opts.value);
  label.append(text, readout);

  const input = el('input', undefined, {
    id: opts.id,
    type: 'range',
    min: String(opts.min),
    max: String(opts.max),
    step: String(opts.step),
  });
  input.value = String(opts.value);
  if (opts.disabled) input.disabled = true;

  let grouped = false;
  input.addEventListener('pointerdown', () => {
    if (!grouped && opts.undo) {
      grouped = true;
      opts.undo.beginGroup(opts.undoLabel ?? `Change ${opts.label}`);
    }
  });
  const finishGroup = () => {
    if (grouped && opts.undo) {
      grouped = false;
      opts.undo.endGroup();
    }
  };
  input.addEventListener('pointerup', finishGroup);
  input.addEventListener('pointercancel', finishGroup);
  input.addEventListener('change', finishGroup);

  input.addEventListener('input', () => {
    const v = Number(input.value);
    readout.textContent = opts.formatValue(v);
    opts.onChange(v);
  });

  root.append(label, input);
  return {
    root,
    input,
    setValue(v: number) {
      if (document.activeElement !== input) {
        input.value = String(v);
      }
      readout.textContent = opts.formatValue(v);
    },
  };
}

export interface DialogButton {
  label: string;
  variant?: 'default' | 'primary' | 'danger';
  onClick: () => void;
}

export interface DialogController {
  open(options: {
    title: string;
    body: HTMLElement | string;
    buttons: readonly DialogButton[];
    onClose?: () => void;
  }): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

export function createDialogController(host: HTMLElement): DialogController {
  let backdrop: HTMLElement | null = null;
  let onCloseCb: (() => void) | undefined;
  let previousFocus: HTMLElement | null = null;

  const close = () => {
    if (!backdrop) return;
    backdrop.remove();
    backdrop = null;
    const cb = onCloseCb;
    onCloseCb = undefined;
    if (previousFocus && document.contains(previousFocus)) {
      previousFocus.focus();
    }
    previousFocus = null;
    cb?.();
  };

  const open: DialogController['open'] = ({ title, body, buttons, onClose }) => {
    close();
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onCloseCb = onClose;

    const titleId = `bfe-dlg-title-${Math.random().toString(36).slice(2, 8)}`;
    backdrop = el('div', 'bfe-dialog-backdrop');
    const dialog = el('div', 'bfe-dialog', {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
    });

    const header = el('div', 'bfe-dialog-header');
    const h = el('h3', 'bfe-dialog-title', { id: titleId });
    h.textContent = title;
    header.appendChild(h);

    const bodyWrap = el('div', 'bfe-dialog-body');
    if (typeof body === 'string') {
      const p = el('p');
      p.textContent = body;
      bodyWrap.appendChild(p);
    } else {
      bodyWrap.appendChild(body);
    }

    const footer = el('div', 'bfe-dialog-footer');
    let primaryBtn: HTMLButtonElement | null = null;
    for (const b of buttons) {
      const variantClass =
        b.variant === 'primary'
          ? ' bfe-btn-primary'
          : b.variant === 'danger'
            ? ' bfe-btn-danger'
            : '';
      const btn = el('button', `bfe-btn${variantClass}`, { type: 'button' });
      btn.textContent = b.label;
      btn.addEventListener('click', () => b.onClick());
      if (b.variant === 'primary') primaryBtn = btn;
      footer.appendChild(btn);
    }

    dialog.append(header, bodyWrap, footer);
    backdrop.appendChild(dialog);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });

    host.appendChild(backdrop);
    const firstInput = bodyWrap.querySelector<HTMLElement>('input, select, button');
    (firstInput ?? primaryBtn ?? footer.querySelector<HTMLElement>('button'))?.focus();
  };

  return {
    open,
    close,
    isOpen: () => backdrop !== null,
    destroy: close,
  };
}
