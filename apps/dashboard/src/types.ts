export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    request_id?: string;
    details?: { path: string; message: string }[];
  };
}

export interface Envelope<T> {
  data: T;
}

export interface Page {
  has_more: boolean;
  next_cursor: string | null;
}

export interface Paged<T> {
  data: T[];
  page: Page;
}

export interface Membership {
  organization_id: string;
  name: string;
  slug: string;
  role: 'OWNER' | 'ADMIN' | 'DEVELOPER' | 'VIEWER';
}

export interface Me {
  user: { id: string; name: string; email: string; created_at: string };
  memberships: Membership[];
}

export interface Endpoint {
  id: string;
  name: string;
  url: string;
  is_active: boolean;
  timeout_ms: number;
  subscriptions: string[];
  created_at: string;
  updated_at: string;
  disabled_at: string | null;
}

export interface EndpointDetail extends Endpoint {
  health: Record<'pending' | 'processing' | 'retry_wait' | 'succeeded' | 'failed' | 'cancelled', number>;
}

export interface Event {
  id: string;
  event_type: string;
  data: unknown;
  source_id: string | null;
  created_at: string;
}

export interface EventDetail extends Event {
  deliveries: Record<'pending' | 'processing' | 'retry_wait' | 'succeeded' | 'failed' | 'cancelled', number>;
}

export type DeliveryStatus = 'PENDING' | 'PROCESSING' | 'RETRY_WAIT' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';

export interface Delivery {
  id: string;
  event_id: string;
  endpoint_id: string;
  status: DeliveryStatus;
  attempt_count: number;
  max_attempts: number;
  replay_count: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  created_at: string;
}

export interface Attempt {
  attempt_number: number;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  outcome: string;
  response_status_code: number | null;
  error_code: string | null;
  error_message: string | null;
  response_body_excerpt: string | null;
  request_url: string;
}

export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AnalyticsOverview {
  from: string;
  to: string;
  events_received: number;
  deliveries: Record<'succeeded' | 'failed' | 'pending' | 'processing' | 'retry_wait' | 'cancelled', number>;
  success_rate: number | null;
  avg_delivery_latency_ms: number | null;
  p95_delivery_latency_ms: number | null;
  recent_failures: {
    delivery_id: string;
    event_id: string;
    endpoint_id: string;
    attempt_number: number | null;
    response_status_code: number | null;
    error_code: string | null;
    error_message: string | null;
    failed_at: string;
  }[];
}

export interface AnalyticsBucket {
  bucket_start: string;
  events_received: number;
  succeeded: number;
  failed: number;
  pending: number;
  processing: number;
  retry_wait: number;
  cancelled: number;
}

export interface AnalyticsTimeseries {
  from: string;
  to: string;
  bucket: 'minute' | 'hour' | 'day';
  series: AnalyticsBucket[];
}
