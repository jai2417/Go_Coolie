import { query } from '../config/db.js';
import { haversineKm } from '../utils/helpers.js';

/**
 * Request ⇄ worker matching rules, shared by:
 *  - dispatch (which workers get notified when a customer posts a request),
 *  - the customer's booking page ("N nearby workers can see your request"),
 *  - the worker dashboard (which open requests a worker sees).
 *
 * A worker receives a broadcast request when ALL of these hold:
 *  1. account active, mobile verified, admin-approved (KYC) and toggled Online;
 *  2. the request's service is the worker's primary service, one of their offered services,
 *     or the worker is a general handyman ('other');
 *  3. the request location is inside the worker's service radius (or either location is unknown).
 */

export const FALLBACK_SERVICE_RADIUS_KM = 20;

/**
 * SQL condition (on alias `w` = workers) that the worker offers the requested service.
 * `slugExpr` is either '?' (bind the slug twice) or a column such as 'b.service_slug'.
 */
export function serviceMatchSql(slugExpr = '?') {
  return `(
  w.primary_service_slug = ${slugExpr}
  OR w.primary_service_slug = 'other'
  OR EXISTS (
    SELECT 1 FROM worker_services ws
    JOIN services s2 ON s2.id = ws.service_id
    WHERE ws.worker_id = w.id AND s2.slug = ${slugExpr} AND ws.is_active = 1
  )
)`;
}

export function workerRadiusKm(worker) {
  return Number(worker?.service_radius_km || FALLBACK_SERVICE_RADIUS_KM);
}

/** Distance from the worker's base to the request, and whether it is inside their radius. */
export function distanceCheck(worker, requestLat, requestLng) {
  const distanceKm = haversineKm(worker?.latitude, worker?.longitude, requestLat, requestLng);
  return {
    distance_km: distanceKm,
    within_radius: distanceKm === null || distanceKm <= workerRadiusKm(worker),
  };
}

/**
 * Why a signed-in (hence active) worker is or is not receiving broadcast requests.
 * Used by the worker dashboard so a worker is never left wondering why nothing arrives.
 */
export function getBroadcastEligibility(worker) {
  const reasons = [];
  if (!worker?.mobile_verified) reasons.push('MOBILE_NOT_VERIFIED');
  if (worker?.verification_status !== 'APPROVED') reasons.push('NOT_APPROVED');
  if (!worker?.is_available) reasons.push('OFFLINE');
  return { eligible: reasons.length === 0, reasons };
}

function makeExec(conn) {
  if (conn && typeof conn.execute === 'function') {
    return async (sql, params) => {
      const [rows] = await conn.execute(sql, params);
      return rows;
    };
  }
  return query;
}

/**
 * Online, approved, mobile-verified workers who should receive a broadcast request for
 * `serviceSlug` at (customerLat, customerLng). Sorted nearest first.
 */
export async function findEligibleWorkersForRequest(
  { serviceSlug, customerLat = null, customerLng = null, excludeWorkerIds = [] },
  conn = null
) {
  const exec = makeExec(conn);
  const rows = await exec(
    `SELECT w.id, w.full_name, w.latitude, w.longitude, w.service_radius_km
     FROM workers w
     WHERE w.is_active = 1
       AND w.is_available = 1
       AND w.verification_status = 'APPROVED'
       AND w.mobile_verified = 1
       AND ${serviceMatchSql('?')}`,
    [serviceSlug, serviceSlug]
  );
  const excluded = new Set(excludeWorkerIds.map(Number));
  return rows
    .filter((w) => !excluded.has(Number(w.id)))
    .map((w) => ({ ...w, ...distanceCheck(w, customerLat, customerLng) }))
    .filter((w) => w.within_radius)
    .sort((a, b) => (a.distance_km ?? Number.MAX_VALUE) - (b.distance_km ?? Number.MAX_VALUE));
}
