import { check } from 'k6';
/* global __ENV, __VU, __ITER */
import http from 'k6/http';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000/api/v1';
export const API_KEY = __ENV.HOOKRELAY_API_KEY || '';

export function ingest(iteration) {
  const response = http.post(
    `${BASE_URL}/events`,
    JSON.stringify({
      event_type: __ENV.EVENT_TYPE || 'load.test',
      data: { iteration, generated_at: new Date().toISOString() },
    }),
    {
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `k6-${__VU}-${__ITER}-${iteration}`,
      },
      tags: { endpoint: 'POST /events' },
    },
  );
  check(response, { 'accepted or rate limited': (res) => res.status === 202 || res.status === 429 });
  return response;
}
