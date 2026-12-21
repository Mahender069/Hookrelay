import { deliveryRequestedSchema } from '@hookrelay/contracts';
import type { ConsumeMessage } from 'amqplib';

export interface MessageAcker {
  ack(message: ConsumeMessage): void;
  nack(message: ConsumeMessage, allUpTo: boolean, requeue: boolean): void;
}

export async function handleDeliveryMessage(
  message: ConsumeMessage,
  channel: MessageAcker,
  processDelivery: (deliveryId: string) => Promise<boolean>,
  onError: (error: unknown, messageId: string) => void,
): Promise<void> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(message.content.toString('utf8')) as unknown;
  } catch {
    channel.nack(message, false, false);
    return;
  }
  const parsed = deliveryRequestedSchema.safeParse(decoded);
  if (!parsed.success) {
    channel.nack(message, false, false);
    return;
  }
  try {
    await processDelivery(parsed.data.delivery_id);
    channel.ack(message);
  } catch (error) {
    onError(error, parsed.data.message_id);
    channel.nack(message, false, true);
  }
}
