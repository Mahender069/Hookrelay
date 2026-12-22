import { sleep } from 'k6';
/* global __ENV, __VU, __ITER */
import { ingest } from './common.js';

export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '2m',
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
};

export default function () {
  ingest(`slow-${Date.now()}-${__VU}-${__ITER}`);
  sleep(Number(__ENV.THINK_SECONDS || 1));
}
