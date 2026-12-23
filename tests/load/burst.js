/* global __ENV, __VU, __ITER */
import { ingest } from './common.js';

export const options = {
  scenarios: {
    burst: {
      executor: 'ramping-arrival-rate',
      startRate: 1,
      timeUnit: '1s',
      stages: [
        { target: Number(__ENV.BURST_RATE || 200), duration: '15s' },
        { target: Number(__ENV.BURST_RATE || 200), duration: '30s' },
        { target: 1, duration: '15s' },
      ],
      preAllocatedVUs: Number(__ENV.VUS || 50),
      maxVUs: Number(__ENV.MAX_VUS || 250),
    },
  },
};

export default function () {
  ingest(`burst-${Date.now()}-${__VU}-${__ITER}`);
}
