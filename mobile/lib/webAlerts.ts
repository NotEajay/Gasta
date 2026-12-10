import type { AlertButton, AlertOptions } from 'react-native';

export interface WebAlertRequest {
  id: number;
  title: string;
  message?: string;
  buttons: AlertButton[];
  options?: AlertOptions;
}

let nextId = 0;
const queue: WebAlertRequest[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

export const webAlert = {
  alert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
    queue.push({ id: ++nextId, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }], options });
    notify();
  },
};

export function currentWebAlert(): WebAlertRequest | null {
  return queue[0] ?? null;
}

export function subscribeWebAlerts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function respondToWebAlert(id: number, buttonIndex: number): void {
  const request = queue[0];
  const button = request?.buttons[buttonIndex];
  if (!request || request.id !== id || !button) return;
  // Remove first: a callback may enqueue its own success/error message.
  queue.shift();
  notify();
  button.onPress?.();
}

export function dismissWebAlert(id: number): void {
  const request = queue[0];
  if (!request || request.id !== id || request.options?.cancelable === false) return;
  const cancelIndex = request.buttons.findIndex(button => button.style === 'cancel');
  if (cancelIndex >= 0) {
    respondToWebAlert(id, cancelIndex);
    return;
  }
  // Escape must never silently confirm a destructive operation.
  queue.shift();
  notify();
  request.options?.onDismiss?.();
}
