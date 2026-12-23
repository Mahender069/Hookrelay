import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { Spinner } from '../auth';
import { ApiError } from '../api/client';
import { formatDate, utcTitle } from '../lib/format';

type ButtonVariant = 'default' | 'outline' | 'ghost' | 'secondary';

export function Button({ variant = 'default', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button className={`ui-button ui-button-${variant} ${className}`.trim()} {...props} />;
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`ui-input ${className}`.trim()} {...props} />;
}

export function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return <label className="field" htmlFor={htmlFor}><span>{label}</span>{children}</label>;
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof ApiError ? error.message : 'Something went wrong while loading this view.';
  return <div className="state-card error-state"><strong>Couldn’t load this data</strong><span>{message}</span>{onRetry && <button className="button secondary" onClick={onRetry}>Try again</button>}</div>;
}

export function LoadingState() { return <div className="state-card"><Spinner /> Loading…</div>; }
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) { return <div className="state-card empty-state"><strong>{title}</strong>{children && <span>{children}</span>}</div>; }

export function Time({ value }: { value: string | null | undefined }) { return <time title={utcTitle(value)}>{formatDate(value)}</time>; }

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close">×</button></div>{children}</div></div>;
}

export function SecretModal({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() { await navigator.clipboard.writeText(value); setCopied(true); }
  return <Modal title={`${label} created`} onClose={onClose}><div className="secret-warning"><strong>Save this value now.</strong><span>For your security, HookRelay will never show it again after you close this window.</span></div><code className="secret-value">{value}</code><div className="modal-actions"><button className="button secondary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy secret'}</button><button className="button primary" onClick={onClose}>I’ve saved it</button></div></Modal>;
}

export function ConfirmButton({ children, message, onConfirm, disabled }: { children: ReactNode; message: string; onConfirm: () => void; disabled?: boolean }) {
  return <button className="button secondary" disabled={disabled} onClick={() => { if (window.confirm(message)) onConfirm(); }}>{children}</button>;
}
