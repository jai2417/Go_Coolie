export type UserRole = 'customer' | 'worker' | 'admin';

export type BookingStatus =
  | 'REQUESTED'
  | 'ACCEPTED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'CANCELLED_BY_CUSTOMER'
  | 'CANCELLED_BY_WORKER';

export interface ServiceCategory {
  id: number;
  slug: string;
  name: string;
  icon: string;
  description: string | null;
  is_active?: number;
  sort_order?: number;
}

export interface CustomerProfile {
  id: number;
  supabase_uid?: string | null;
  email: string | null;
  full_name: string;
  phone_country_code?: string | null;
  phone: string | null;
  mobile_verified?: number | boolean;
  mobile_verified_at?: string | null;
  gender: string | null;
  age: number | null;
  avatar_url: string | null;
  default_address: string | null;
  latitude: number | null;
  longitude: number | null;
  approx_lat?: number | null;
  approx_lng?: number | null;
  wallet_balance: number;
  has_password?: boolean;
  is_active?: number;
  created_at?: string;
}

export interface CustomerAddress {
  id: number;
  customer_id: number;
  label: string;
  address_line: string;
  latitude: number | null;
  longitude: number | null;
  approx_lat?: number | null;
  approx_lng?: number | null;
  is_default: number;
}

export interface WorkerProfile {
  id: number;
  supabase_uid?: string | null;
  email?: string | null;
  full_name: string;
  phone_country_code?: string | null;
  phone?: string | null;
  mobile_verified?: number | boolean;
  mobile_verified_at?: string | null;
  dob?: string | null;
  gender?: string | null;
  city_area: string | null;
  primary_service_slug: string;
  custom_profession: string | null;
  experience_level: 'Beginner' | 'Skilled' | 'Expert';
  experience_years: number;
  service_radius_km: number;
  home_address?: string | null;
  latitude: number | null;
  longitude: number | null;
  approx_lat?: number | null;
  approx_lng?: number | null;
  bio: string | null;
  hourly_rate: number;
  upi_id?: string | null;
  avatar_url: string | null;
  is_available: number;
  verification_status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_RESUBMISSION';
  verification_note?: string | null;
  rating_avg: number;
  total_jobs: number;
  trust_points: number;
  service_name?: string;
  service_icon?: string;
  distance_km?: number | null;
  eta_minutes?: number;
  documents?: WorkerDocument[];
  has_password?: boolean;
  is_active?: number;
}

export interface WorkerDocument {
  id: number;
  worker_id: number;
  doc_type: 'AADHAAR_FRONT' | 'AADHAAR_BACK' | 'SELFIE_WITH_ID' | 'EXPERIENCE_CERT' | 'SKILL_PROOF';
  file_url: string;
  file_name: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  rejection_reason: string | null;
  created_at: string;
}

export interface WorkerQuotation {
  id: number;
  booking_id: number;
  worker_id: number;
  worker_name?: string;
  worker_rating?: number;
  experience_years?: number;
  verification_status?: string;
  labor_rate: number;
  estimated_total: number;
  parts_estimate: number;
  notes: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  created_at: string;
}

export interface BookingStatusHistoryItem {
  id: number;
  booking_id: number;
  from_status: string | null;
  to_status: string;
  changed_by_role: string;
  note: string | null;
  created_at: string;
}

export interface PaymentRecord {
  id: number;
  booking_id: number;
  amount: number;
  commission_amount: number;
  net_worker_amount: number;
  method: 'CASH' | 'UPI' | 'WALLET' | 'CARD';
  status: 'PENDING' | 'AWAITING_CONFIRMATION' | 'COMPLETED' | 'FAILED' | 'REFUNDED';
  transaction_ref: string | null;
}

export interface ReviewRecord {
  id: number;
  booking_id: number;
  rating: number;
  tags_json: string | null;
  comment: string | null;
  customer_name?: string;
  created_at: string;
}

export interface Booking {
  id: number;
  customer_id: number;
  worker_id: number | null;
  service_slug: string;
  custom_service: string | null;
  service_name?: string;
  service_icon?: string;
  problem_description: string;
  notes: string | null;
  scheduled_type: 'NOW' | 'SCHEDULED';
  scheduled_at: string | null;
  address_text: string;
  customer_lat: number | null;
  customer_lng: number | null;
  status: BookingStatus;
  arrival_code: string | null;
  worker_started_at: string | null;
  worker_completed_at: string | null;
  duration_seconds: number;
  quoted_amount: number | null;
  parts_amount: number;
  discount_amount?: number;
  bill_notes?: string | null;
  additional_charges: number;
  additional_charges_note: string | null;
  additional_charges_approved: number;
  total_amount: number;
  commission_percent?: number;
  is_direct_request?: boolean;
  payment_status?: string | null;
  payment_method?: string | null;
  cancel_reason: string | null;
  created_at: string;
  customer_name?: string;
  customer_phone?: string;
  worker_name?: string;
  worker_phone?: string;
  worker_hourly_rate?: number;
  worker_upi_id?: string | null;
  worker_rating?: number;
  worker_lat?: number | null;
  worker_lng?: number | null;
  worker_service?: string;
  worker_custom_profession?: string | null;
  worker_experience_years?: number;
  distance_km?: number | null;
  already_quoted?: number;
  pending_quotes_count?: number;
  history?: BookingStatusHistoryItem[];
  quotations?: WorkerQuotation[];
  payment?: PaymentRecord | null;
  review?: ReviewRecord | null;
  /** Customer view while REQUESTED: who can currently see the request */
  dispatch?: BookingDispatchSummary | null;
}

export type BookingDispatchSummary =
  | { mode: 'direct'; worker_name: string | null }
  | { mode: 'broadcast'; eligible_workers: number };

/** Result of creating a request: how it was delivered to workers */
export interface BookingDispatchResult {
  mode: 'direct' | 'broadcast';
  notified_workers: number;
}

export type BroadcastBlockReason = 'MOBILE_NOT_VERIFIED' | 'NOT_APPROVED' | 'OFFLINE';

/** Worker view: whether nearby customer requests can reach this worker, and why not */
export interface WorkerBroadcastStatus {
  eligible: boolean;
  blocked_reasons: BroadcastBlockReason[];
  hidden_open_requests: number;
  service_radius_km: number | null;
  has_location: boolean;
}

export interface WorkerInbox {
  myJobs: Booking[];
  openRequests: Booking[];
  directRequests?: Booking[];
  broadcast?: WorkerBroadcastStatus;
}

export interface ChatMessage {
  id: number;
  booking_id: number;
  sender_role: 'CUSTOMER' | 'WORKER' | 'ADMIN';
  sender_id: number;
  message_text: string;
  created_at: string;
}

export interface Complaint {
  id: number;
  booking_id: number | null;
  raised_by_role: 'CUSTOMER' | 'WORKER';
  raised_by_id: number;
  subject: string;
  description: string;
  status: 'OPEN' | 'IN_REVIEW' | 'RESOLVED' | 'DISMISSED';
  admin_notes: string | null;
  created_at: string;
}

export interface AppNotification {
  id: number;
  recipient_role: 'CUSTOMER' | 'WORKER' | 'ADMIN';
  recipient_id: number;
  booking_id: number | null;
  title: string;
  message: string;
  read_at: string | null;
  created_at: string;
}

export interface WorkerOfferedService {
  id: number;
  service_id: number;
  slug: string;
  name: string;
  icon: string;
  skills: string | null;
  quoted_rate: number | null;
  is_active: number;
}

export interface WorkerAvailabilitySlot {
  id?: number;
  available_date: string | null;
  weekday: number | null;
  start_time: string;
  end_time: string;
  is_available: number;
}

export interface AuthSession {
  token: string;
  role: UserRole;
  user:
    | CustomerProfile
    | WorkerProfile
    | { id: number; email: string; full_name: string; role: string; has_password?: boolean };
}
