import type { Channel } from 'amqplib';

export const DELIVERY_EXCHANGE = 'hookrelay.events';
export const DELIVERY_QUEUE = 'delivery.pending';
export const DELIVERY_DEAD_LETTER_EXCHANGE = 'hookrelay.dlx';
export const DELIVERY_DEAD_LETTER_QUEUE = 'delivery.dead';
export const DELIVERY_ROUTING_KEY = 'delivery.requested';

/** Durable, idempotent topology shared by publisher and consumer startup. */
export async function assertDeliveryTopology(channel: Channel): Promise<void> {
  await channel.assertExchange(DELIVERY_EXCHANGE, 'topic', { durable: true });
  await channel.assertExchange(DELIVERY_DEAD_LETTER_EXCHANGE, 'direct', { durable: true });
  await channel.assertQueue(DELIVERY_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': DELIVERY_DEAD_LETTER_EXCHANGE,
      'x-dead-letter-routing-key': 'delivery.dead',
      'x-delivery-limit': 5,
    },
  });
  await channel.assertQueue(DELIVERY_DEAD_LETTER_QUEUE, { durable: true });
  await channel.bindQueue(DELIVERY_QUEUE, DELIVERY_EXCHANGE, DELIVERY_ROUTING_KEY);
  await channel.bindQueue(
    DELIVERY_DEAD_LETTER_QUEUE,
    DELIVERY_DEAD_LETTER_EXCHANGE,
    'delivery.dead',
  );
}
