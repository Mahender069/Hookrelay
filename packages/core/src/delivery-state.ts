export type DeliveryStatus =
  'PENDING' | 'PROCESSING' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';

export const DELIVERY_TRANSITIONS: Record<DeliveryStatus, readonly DeliveryStatus[]> = {
  PENDING: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SUCCEEDED', 'RETRY_WAIT', 'FAILED', 'CANCELLED'],
  RETRY_WAIT: ['PENDING', 'CANCELLED'],
  FAILED: ['PENDING'],
  CANCELLED: ['PENDING'],
  SUCCEEDED: [],
};

export function canTransition(from: string, to: string): boolean {
  if (!(from in DELIVERY_TRANSITIONS) || !(to in DELIVERY_TRANSITIONS)) return false;
  return DELIVERY_TRANSITIONS[from as DeliveryStatus].includes(to as DeliveryStatus);
}
