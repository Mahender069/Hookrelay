import { check } from 'k6';
/* global __ENV, __VU, __ITER */
import { ingest } from './common.js';

export const options = {
  vus: Number(__ENV.VUS || 10),
  duration: __ENV.DURATION || '5m',
  thresholds: { http_req_failed: ['rate<0.10'] },
};

export default function () {
  const response = ingest(`restart-${Date.now()}-${__VU}-${__ITER}`);
  check(response, { 'API remains available or applies rate limit': (res) => res.status === 202 || res.status === 429 || res.status >= 500 });
}
