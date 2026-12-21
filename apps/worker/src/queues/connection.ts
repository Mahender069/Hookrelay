import amqp, { type ChannelModel } from 'amqplib';

export function connectRabbit(url: string): Promise<ChannelModel> {
  return amqp.connect(url);
}
