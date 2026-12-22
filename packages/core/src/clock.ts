export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export type Rng = () => number;

export const systemRng: Rng = () => Math.random();
