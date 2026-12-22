import { check } from 'k6';
/* global __ENV, __VU, __ITER */
import { ingest } from './common.js';

export const options = {
  scenarios: {
    ingestion: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 50),
      timeUnit: '1s',
      duration: __ENV.DURATION || '2m',
      preAllocatedVUs: Number(__ENV.VUS || 20),
      maxVUs: Number(__ENV.MAX_VUS || 100),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    http_req_duration: ['p(95)<500'],
  },
};

export default function () {
  const response = ingest(`${Date.now()}-${__VU}-${__ITER}`);
  check(response, { 'response body is bounded': (res) => res.body.length < 4096 });
}
