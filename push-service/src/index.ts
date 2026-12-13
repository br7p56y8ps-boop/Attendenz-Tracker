import { buildPushPayload, type PushSubscription as WebPushSubscription, type VapidKeys } from '@block65/webcrypto-web-push';

const MAX_BODY_BYTES = 128 * 1024;
const MAX_OCCURRENCES = 500;
const DEVICE_TTL_DAYS = 45;
const DEFAULT_ALLOWED_ORIGIN = 'https://benz-attendance-tracker.pages.dev';
const CATEGORY_VALUES = new Set(['academic', 'clinical', 'sgt', 'ward', 'block']);
// Keep this list synchronized with artifacts/src/lib/webPush.ts.
const DOCUMENTED_PUSH_ENDPOINTS = [
  'https://fcm.googleapis.com/',
  'https://updates.push.services.mozilla.com/',
  'https://wns2-par02p.notify.windows.com/',
  'https://web.push.apple.com/',
] as const;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;
function compareVersions(left: string, right: string): number {
  const parse = (value: string) => value.split(/[+-]/, 1)[0].split('.').map(part => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  }
  return 0;
}

function isManualUpdateAvailable(
  installedVersion: string,
  installedBuildRevision: string,
  releaseVersion: string | undefined,
  releaseMode: string | undefined,
  releaseBuildRevision: string | undefined,
): boolean {
  if (releaseMode !== 'manual' || !releaseVersion) return false;
  const versionComparison = compareVersions(installedVersion || 'legacy', releaseVersion);
  if (versionComparison < 0) return true;
  return versionComparison === 0
    && Boolean(releaseBuildRevision)
    && installedBuildRevision !== releaseBuildRevision;
}
// Cloudflare Worker isolates do not share memory; durable cross-isolate limiting
// would require an external store. Expired buckets are pruned on each request.
const rateLimitBuckets = new Map<string, { startedAt: number; count: number }>();

export interface Env {
  DB: D1Database;
  VAPID_SUBJECT: string;
  VAPID_SERVER_PUBLIC_KEY: string;
  VAPID_SERVER_PRIVATE_KEY: string;
  ALLOWED_ORIGIN?: string;
  RELEASE_VERSION?: string;
  RELEASE_MODE?: string;
  RELEASE_BUILD_REVISION?: string;
}

export interface A1Preferences {
  needAttentionSummary: boolean;
  needAttentionSubjects: boolean;
  safeToMiss: boolean;
  lastPlannedClassToday: boolean;
  firstClassOfDay: boolean;
  beforeClassWarnings: boolean;
  allScheduledClasses: boolean;
  unmarkedAttendanceToday: boolean;
  updateAvailable?: boolean;
  blockPlacementReminder?: boolean;
  leadMinutes: 15 | 30 | 60;
  nightlyReminderTime: string;
}

export interface ReminderOccurrence {
  id: string;
  localDate: string;
  startMinute: number;
  endMinute: number;
  subjectLabel: string;
  category: 'academic' | 'clinical' | 'sgt' | 'ward' | 'block';
  needsAttention: boolean;
  attentionLevel: 'mustAttend' | 'needAttention' | 'safeToMiss' | 'onTrack' | 'neutral';
  attendanceMarked: boolean;
  status: 'unmarked' | 'attended' | 'missed' | 'off' | 'completed';
  isFinalForSubject: boolean;
}

export interface A1ReminderPayload {
  version: 3;
  appVersion?: string;
  appBuildRevision?: string;
  deviceId: string;
  deviceToken: string;
  subscription: WebPushSubscription;
  timezone: string;
  notificationsEnabled: boolean;
  preferences: A1Preferences;
  blockPlacementReminder?: { id: string; departmentName: string; endDate: string; reminderDate: string } | null;
  occurrences: ReminderOccurrence[];
}

interface ScheduledController {
  scheduledTime: number;
}

type DeviceRow = {
  device_id: string;
  subscription_json: string;
  timezone: string;
  notifications_enabled: number;
  midnight_need_attention: number;
  final_class_today: number;
  first_class_today: number;
  pre_class_need_attention: number;
  all_scheduled_digest: number;
  lead_minutes: number;
  nightly_reminder_time: string;
  need_attention_subjects: number;
  safe_to_miss: number;
  unmarked_attendance_today: number;
  app_version: string;
  app_build_revision: string;
  update_available: number;
  block_placement_reminder_enabled?: number;
  block_reminder_id?: string | null;
  block_reminder_date?: string | null;
  block_reminder_end_date?: string | null;
  block_reminder_label?: string | null;
};

type OccurrenceRow = ReminderOccurrence & { device_id: string };

type D1Database = {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
};

type D1PreparedStatement = {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};
type PushDevice = Pick<DeviceRow, 'device_id' | 'subscription_json'>;

const json = (body: unknown, status = 200, origin = DEFAULT_ALLOWED_ORIGIN): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-allow-methods': 'POST, DELETE, OPTIONS',
      'vary': 'Origin',
    },
  });

const error = (message: string, status: number, origin: string): Response =>
  json({ error: message }, status, origin);

function allowedOrigin(request: Request, env: Env): string {
  const configured = env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN;
  const requestOrigin = request.headers.get('Origin');
  return requestOrigin === configured ? configured : DEFAULT_ALLOWED_ORIGIN;
}

function hasAllowedOrigin(request: Request, env: Env): boolean {
  const configured = env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN;
  const requestOrigin = request.headers.get('Origin');
  return requestOrigin === configured;
}

function isValidId(value: unknown, min = 8, max = 128): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}

function isValidDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function isValidNightlyReminderTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return false;
  const [hour, minute] = value.split(':').map(Number);
  const total = hour * 60 + minute;
  return total >= 22 * 60 + 30 || total <= 2 * 60;
}

function isValidTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

function isValidOccurrence(value: unknown): value is ReminderOccurrence {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ReminderOccurrence>;
  return (
    isValidId(item.id, 1, 120) &&
    isValidDate(item.localDate) &&
    Number.isInteger(item.startMinute) &&
    (item.startMinute as number) >= 0 &&
    (item.startMinute as number) <= 1439 &&
    Number.isInteger(item.endMinute) &&
    (item.endMinute as number) >= (item.startMinute as number) &&
    (item.endMinute as number) <= 1440 &&
    typeof item.subjectLabel === 'string' &&
    item.subjectLabel.trim().length > 0 &&
    item.subjectLabel.length <= 120 &&
    typeof item.category === 'string' &&
    CATEGORY_VALUES.has(item.category) &&
    typeof item.needsAttention === 'boolean' &&
    ['mustAttend', 'needAttention', 'safeToMiss', 'onTrack', 'neutral'].includes(item.attentionLevel as string) &&
    typeof item.attendanceMarked === 'boolean' &&
    (item.status === undefined || ['unmarked', 'attended', 'missed', 'off', 'completed'].includes(item.status as string)) &&
    typeof item.isFinalForSubject === 'boolean'
  );
}

function isValidBlockPlacementReminder(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const reminder = value as Record<string, unknown>;
  if (!isValidId(reminder.id, 1, 120) || typeof reminder.departmentName !== 'string' || !reminder.departmentName.trim() || reminder.departmentName.length > 120 || !isValidDate(reminder.endDate) || !isValidDate(reminder.reminderDate)) return false;
  const previousDay = new Date(`${reminder.endDate}T00:00:00Z`);
  previousDay.setUTCDate(previousDay.getUTCDate() - 1);
  return previousDay.toISOString().slice(0, 10) === reminder.reminderDate;
}

function isDocumentedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && DOCUMENTED_PUSH_ENDPOINTS.some(prefix => endpoint.startsWith(prefix));
  } catch {
    return false;
  }
}

function isValidSubscription(value: unknown): value is WebPushSubscription {
  if (!value || typeof value !== 'object') return false;
  const subscription = value as Partial<WebPushSubscription>;
  return Boolean(
    typeof subscription.endpoint === 'string' && isDocumentedPushEndpoint(subscription.endpoint) && subscription.endpoint.length <= 2048 &&
    subscription.keys && typeof subscription.keys.p256dh === 'string' && subscription.keys.p256dh.length >= 40 && subscription.keys.p256dh.length <= 200 &&
    typeof subscription.keys.auth === 'string' && subscription.keys.auth.length >= 16 && subscription.keys.auth.length <= 200
  );
}

function isValidPreferences(value: unknown): value is A1Preferences {
  if (!value || typeof value !== 'object') return false;
  const prefs = value as Partial<A1Preferences>;
  return (
    typeof prefs.needAttentionSummary === 'boolean' &&
    typeof prefs.needAttentionSubjects === 'boolean' &&
    typeof prefs.safeToMiss === 'boolean' &&
    typeof prefs.lastPlannedClassToday === 'boolean' &&
    typeof prefs.firstClassOfDay === 'boolean' &&
    typeof prefs.beforeClassWarnings === 'boolean' &&
    typeof prefs.allScheduledClasses === 'boolean' &&
    typeof prefs.unmarkedAttendanceToday === 'boolean' &&
    (prefs.updateAvailable === undefined || typeof prefs.updateAvailable === 'boolean') &&
    (prefs.blockPlacementReminder === undefined || typeof prefs.blockPlacementReminder === 'boolean') &&
    (prefs.leadMinutes === 15 || prefs.leadMinutes === 30 || prefs.leadMinutes === 60) &&
    isValidNightlyReminderTime(prefs.nightlyReminderTime)
  );
}

function validatePayload(payload: unknown): payload is A1ReminderPayload {
  if (!payload || typeof payload !== 'object') return false;
  const item = payload as Partial<A1ReminderPayload>;
  return (
    item.version === 3 &&
    (item.appVersion === undefined || (typeof item.appVersion === 'string' && item.appVersion.length > 0 && item.appVersion.length <= 32)) &&
    (item.appBuildRevision === undefined || (typeof item.appBuildRevision === 'string' && item.appBuildRevision.length > 0 && item.appBuildRevision.length <= 200)) &&
    isValidId(item.deviceId, 16, 96) &&
    isValidId(item.deviceToken, 32, 160) &&
    isValidSubscription(item.subscription) &&
    isValidTimezone(item.timezone) &&
    typeof item.notificationsEnabled === 'boolean' &&
    isValidPreferences(item.preferences) &&
    isValidBlockPlacementReminder(item.blockPlacementReminder) &&
    Array.isArray(item.occurrences) &&
    item.occurrences.length <= MAX_OCCURRENCES &&
    item.occurrences.every(isValidOccurrence)
  );
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readJson(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) throw new Error('payload_too_large');
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error('payload_too_large');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
}

function authToken(request: Request): string | null {
  const value = request.headers.get('Authorization') || '';
  return value.startsWith('Bearer ') ? value.slice(7).trim() : null;
}

function expiryIso(now = Date.now()): string {
  return new Date(now + DEVICE_TTL_DAYS * 86_400_000).toISOString();
}

function boolInt(value: boolean): number {
  return value ? 1 : 0;
}

function clientAddress(request: Request): string {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0].trim() || 'unknown';
}

function consumeRateLimit(request: Request, deviceId?: string): boolean {
  const now = Date.now();
  for (const [key, bucket] of rateLimitBuckets) {
    if (now - bucket.startedAt >= RATE_LIMIT_WINDOW_MS) rateLimitBuckets.delete(key);
  }
  const keys = [`ip:${clientAddress(request)}`, deviceId ? `device:${deviceId}` : null].filter((key): key is string => Boolean(key));
  for (const key of keys) {
    const existing = rateLimitBuckets.get(key);
    if (!existing || now - existing.startedAt >= RATE_LIMIT_WINDOW_MS) rateLimitBuckets.set(key, { startedAt: now, count: 1 });
    else if (existing.count >= RATE_LIMIT_MAX_REQUESTS) return false;
    else existing.count += 1;
  }
  return true;
}

async function syncDevice(request: Request, env: Env): Promise<Response> {
  const origin = allowedOrigin(request, env);
  if (!hasAllowedOrigin(request, env)) return error('origin_not_allowed', 403, origin);
  const token = authToken(request);
  if (!token || token.length < 32) return error('authorization_required', 401, origin);
  if (!consumeRateLimit(request)) return error('rate_limited', 429, origin);

  let payload: unknown;
  try {
    payload = await readJson(request);
  } catch (cause) {
    return error(cause instanceof Error && cause.message === 'payload_too_large' ? 'payload_too_large' : 'invalid_json', 400, origin);
  }
  if (!validatePayload(payload)) return error('invalid_reminder_payload', 400, origin);

  const now = new Date().toISOString();
  const tokenHash = await hashToken(token);
  const existing = await env.DB.prepare(
    'SELECT device_id, token_hash FROM devices WHERE device_id = ?1',
  ).bind(payload.deviceId).first<{ device_id: string; token_hash: string }>();

  if (existing && existing.token_hash !== tokenHash) return error('device_authorization_failed', 401, origin);

  const deviceStatement = env.DB.prepare(
    `INSERT INTO devices (
      device_id, token_hash, subscription_json, timezone, notifications_enabled,
      midnight_need_attention, final_class_today, first_class_today,
      pre_class_need_attention, all_scheduled_digest,
      lead_minutes, nightly_reminder_time, need_attention_subjects, safe_to_miss, unmarked_attendance_today,
      app_version, app_build_revision, update_available, block_placement_reminder_enabled,
      block_reminder_id, block_reminder_date, block_reminder_end_date, block_reminder_label, last_sync_at, expires_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)
    ON CONFLICT(device_id) DO UPDATE SET
      token_hash = excluded.token_hash,
      subscription_json = excluded.subscription_json,
      timezone = excluded.timezone,
      notifications_enabled = excluded.notifications_enabled,
      midnight_need_attention = excluded.midnight_need_attention,
      final_class_today = excluded.final_class_today,
      first_class_today = excluded.first_class_today,
      pre_class_need_attention = excluded.pre_class_need_attention,
      all_scheduled_digest = excluded.all_scheduled_digest,
      lead_minutes = excluded.lead_minutes,
      nightly_reminder_time = excluded.nightly_reminder_time,
      need_attention_subjects = excluded.need_attention_subjects,
      safe_to_miss = excluded.safe_to_miss,
      unmarked_attendance_today = excluded.unmarked_attendance_today,
      app_version = excluded.app_version,
      app_build_revision = excluded.app_build_revision,
      update_available = excluded.update_available,
      block_placement_reminder_enabled = excluded.block_placement_reminder_enabled,
      block_reminder_id = excluded.block_reminder_id,
      block_reminder_date = excluded.block_reminder_date,
      block_reminder_end_date = excluded.block_reminder_end_date,
      block_reminder_label = excluded.block_reminder_label,
      last_sync_at = excluded.last_sync_at,
      expires_at = excluded.expires_at`,
    ).bind(
    payload.deviceId,
    tokenHash,
    JSON.stringify(payload.subscription),
    payload.timezone,
    boolInt(payload.notificationsEnabled),
    boolInt(payload.preferences.needAttentionSummary),
    boolInt(payload.preferences.lastPlannedClassToday),
    boolInt(payload.preferences.firstClassOfDay),
    boolInt(payload.preferences.beforeClassWarnings),
    boolInt(payload.preferences.allScheduledClasses),
    payload.preferences.leadMinutes,
    payload.preferences.nightlyReminderTime,
    boolInt(payload.preferences.needAttentionSubjects),
    boolInt(payload.preferences.safeToMiss),
    boolInt(payload.preferences.unmarkedAttendanceToday),
    payload.appVersion || 'legacy',
    payload.appBuildRevision || 'legacy',
    boolInt(payload.preferences.updateAvailable === true),
    boolInt(payload.preferences.blockPlacementReminder === true),
    payload.blockPlacementReminder?.id || null,
    payload.blockPlacementReminder?.reminderDate || null,
    payload.blockPlacementReminder?.endDate || null,
    payload.blockPlacementReminder?.departmentName || null,
    now,
    expiryIso(),
  );

  const statements: D1PreparedStatement[] = [
    deviceStatement,
    env.DB.prepare('DELETE FROM occurrences WHERE device_id = ?1').bind(payload.deviceId),
    ...payload.occurrences.map(occurrence => env.DB.prepare(
      `INSERT INTO occurrences (
        occurrence_id, device_id, local_date, start_minute, subject_label,
        category, needs_attention, attention_level, attendance_marked, status, end_minute, is_final_for_subject, created_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    ).bind(
      occurrence.id,
      payload.deviceId,
      occurrence.localDate,
      occurrence.startMinute,
      occurrence.subjectLabel.trim(),
      occurrence.category,
      boolInt(occurrence.needsAttention),
      occurrence.attentionLevel,
      boolInt(occurrence.attendanceMarked),
      occurrence.status || (occurrence.attendanceMarked ? 'attended' : 'unmarked'),
      occurrence.endMinute,
      boolInt(occurrence.isFinalForSubject),
      now,
    )),
  ];

  await env.DB.batch(statements);
  try {
    await sendManualUpdateAvailable(
      env,
      { device_id: payload.deviceId, subscription_json: JSON.stringify(payload.subscription) },
      payload.appVersion || 'legacy',
      payload.appBuildRevision || 'legacy',
      payload.notificationsEnabled && payload.preferences.updateAvailable === true,
    );
  } catch (cause) {
    console.error('Update notification delivery failed', payload.deviceId, cause instanceof Error ? cause.message : 'unknown_error');
  }
  return json({ ok: true, expiresAt: expiryIso(), occurrenceCount: payload.occurrences.length }, 200, origin);
}

async function deleteDevice(request: Request, env: Env): Promise<Response> {
  const origin = allowedOrigin(request, env);
  if (!hasAllowedOrigin(request, env)) return error('origin_not_allowed', 403, origin);
  const token = authToken(request);
  if (!token) return error('authorization_required', 401, origin);
  const deviceId = new URL(request.url).searchParams.get('deviceId');
  if (!isValidId(deviceId, 16, 96)) return error('invalid_device_id', 400, origin);
  if (!consumeRateLimit(request, deviceId)) return error('rate_limited', 429, origin);
  const tokenHash = await hashToken(token);
  const existing = await env.DB.prepare(
    'SELECT token_hash FROM devices WHERE device_id = ?1',
  ).bind(deviceId).first<{ token_hash: string }>();
  if (existing && existing.token_hash !== tokenHash) return error('device_authorization_failed', 401, origin);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM deliveries WHERE device_id = ?1').bind(deviceId),
    env.DB.prepare('DELETE FROM occurrences WHERE device_id = ?1').bind(deviceId),
    env.DB.prepare('DELETE FROM devices WHERE device_id = ?1').bind(deviceId),
  ]);
  return json({ ok: true }, 200, origin);
}

function localClock(timestamp: number, timezone: string): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find(part => part.type === type)?.value || '0';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

function cleanLabel(value: string, category: OccurrenceRow['category']): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  const suffixMatch = normalized.match(/\s+\((Lecture\/Integrated|Lecture|Integrated|Clinical|SGT|Block)\)$/i);
  const base = (suffixMatch ? normalized.slice(0, suffixMatch.index) : normalized).trim().slice(0, 120);
  const existingKind = suffixMatch?.[1].toLowerCase();
  const kind = category === 'block'
    ? 'Block'
    : category === 'sgt'
      ? 'SGT'
      : category === 'clinical' || category === 'ward'
        ? 'Clinical'
        : existingKind === 'integrated'
          ? 'Integrated'
          : 'Lecture';
  return `${base} (${kind})`;
}

function formatMinute(totalMinutes: number): string {
  const hour24 = Math.floor(totalMinutes / 60) % 24;
  const minute = totalMinutes % 60;
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function isWithinFiveMinuteWindow(currentMinute: number, dueMinute: number): boolean {
  return currentMinute >= dueMinute && currentMinute < dueMinute + 5;
}

function parseReminderTime(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function nightlyScheduleDate(localDate: string, currentMinute: number): string {
  if (currentMinute <= 2 * 60) return localDate;
  const date = new Date(`${localDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isWithinNightlyWindow(currentMinute: number, dueMinute: number): boolean {
  if (dueMinute >= 22 * 60 + 30) return currentMinute >= dueMinute && currentMinute < dueMinute + 5;
  return currentMinute >= dueMinute && currentMinute < dueMinute + 5 && currentMinute <= 2 * 60;
}

function isBeforeClassDue(currentMinute: number, startMinute: number, leadMinutes: number): boolean {
  return isWithinFiveMinuteWindow(currentMinute, startMinute - leadMinutes);
}

async function sendPush(env: Env, subscription: WebPushSubscription, heading: string, body: string, url: string, collapseId: string): Promise<string | null> {
  if (!env.VAPID_SUBJECT || !env.VAPID_SERVER_PUBLIC_KEY || !env.VAPID_SERVER_PRIVATE_KEY) {
    throw new Error('vapid_secrets_missing');
  }
  const vapid: VapidKeys = {
    subject: env.VAPID_SUBJECT,
    publicKey: env.VAPID_SERVER_PUBLIC_KEY,
    privateKey: env.VAPID_SERVER_PRIVATE_KEY,
  };
  const notification = buildNotificationData(heading, body, url);
  const payload = await buildPushPayload({
    data: JSON.stringify(notification),
    options: { ttl: 300, urgency: 'high', topic: collapseId.slice(0, 32) },
  }, subscription, vapid);
  const response = await fetch(subscription.endpoint, payload as RequestInit);
  if (!response.ok) throw new Error(`push_${response.status}`);
  return crypto.randomUUID();
}

function buildNotificationData(title: string, body: string, url: string): { title: string; body: string; url: string } {
  return { title, body: body.trim(), url };
}

async function deliverIfNew(env: Env, device: PushDevice, deliveryKey: string, heading: string, body: string, url: string): Promise<boolean> {
  const existing = await env.DB.prepare(
    'SELECT delivery_key FROM deliveries WHERE delivery_key = ?1',
  ).bind(deliveryKey).first<{ delivery_key: string }>();
  if (existing) return false;
  let subscription: WebPushSubscription;
  try { subscription = JSON.parse(device.subscription_json) as WebPushSubscription; } catch { throw new Error('subscription_invalid'); }
  const messageId = await sendPush(env, subscription, heading, body, url, deliveryKey);
  if (!messageId) return false;
  await env.DB.prepare(
    'INSERT OR IGNORE INTO deliveries (delivery_key, device_id, sent_at, push_message_id) VALUES (?1, ?2, ?3, ?4)',
  ).bind(deliveryKey, device.device_id, new Date().toISOString(), messageId).run();
  return true;
}

async function sendManualUpdateAvailable(
  env: Env,
  device: PushDevice,
  installedVersion: string,
  installedBuildRevision: string,
  enabled: boolean,
): Promise<boolean> {
  const releaseVersion = env.RELEASE_VERSION;
  if (!enabled || !isManualUpdateAvailable(installedVersion, installedBuildRevision, releaseVersion, env.RELEASE_MODE, env.RELEASE_BUILD_REVISION)) return false;
  const versionComparison = compareVersions(installedVersion || 'legacy', releaseVersion!);
  const releaseIdentity = `${releaseVersion}:${env.RELEASE_BUILD_REVISION || releaseVersion}`;
  const body = versionComparison === 0
    ? `A new build of version ${releaseVersion} is ready. Open the app to review and update.`
    : `A new version ${releaseVersion} is ready. Open the app to review and update.`;
  return deliverIfNew(
    env,
    device,
    `${device.device_id}:update-available:${releaseIdentity}`,
    'Update Available',
    body,
    DEFAULT_ALLOWED_ORIGIN,
  );
}

function listNames(rows: OccurrenceRow[], limit = 6): string {
  const names = [...new Set(rows.map(row => cleanLabel(row.subjectLabel, row.category)))];
  const visible = names.slice(0, limit);
  const suffix = names.length > limit ? ` and ${names.length - limit} more` : '';
  return `${visible.join(', ')}${suffix}`;
}

function listLeadNames(rows: OccurrenceRow[], limit = 6): string {
  const names = [...new Set(rows.map(row => cleanLabel(row.subjectLabel, row.category)))];
  const clinicalCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.category !== 'clinical') continue;
    const label = cleanLabel(row.subjectLabel, row.category);
    clinicalCounts.set(label, (clinicalCounts.get(label) || 0) + 1);
  }
  const visible = names.slice(0, limit).map(name => {
    const count = clinicalCounts.get(name) || 0;
    return count >= 2 ? `${name} — Attend BOTH` : count === 1 ? `${name} — Attend ONE of them` : name;
  });
  const suffix = names.length > limit ? ` and ${names.length - limit} more` : '';
  return `${visible.join(', ')}${suffix}`;
}

function leadReminderDetails(item: OccurrenceRow): { title: string; description: string } {
  if (item.attentionLevel === 'mustAttend') return { title: 'Must Attend Reminder', description: 'This class is important for your attendance. Attending it will help you stay on track.' };
  if (item.attentionLevel === 'needAttention') return { title: 'Need Attention Reminder', description: 'This class needs your attention. Attending it will help keep your attendance at a safe level.' };
  return { title: 'Safe to Miss Reminder', description: 'You are currently on track. Missing this class should still be okay and keep you on track.' };
}

async function processDevice(env: Env, device: DeviceRow, scheduledAt: number): Promise<void> {
  const clock = localClock(scheduledAt, device.timezone);
  if (device.notifications_enabled && device.block_placement_reminder_enabled && device.block_reminder_id && device.block_reminder_date === clock.date && device.block_reminder_label) {
    const endDate = device.block_reminder_end_date ? new Date(`${device.block_reminder_end_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'tomorrow';
    await deliverIfNew(env, device, `${device.device_id}:block-placement:${device.block_reminder_id}:${device.block_reminder_date}`, 'Block Placement Ends Tomorrow', `${device.block_reminder_label} placement ends tomorrow (${endDate}). Open the Block Posting Logbook to add the next department placement.`, `${DEFAULT_ALLOWED_ORIGIN}/block-posting`);
  }
  if (device.notifications_enabled && device.block_placement_reminder_enabled && device.block_reminder_id && device.block_reminder_end_date === clock.date && device.block_reminder_label) {
    const endDate = new Date(`${device.block_reminder_end_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    await deliverIfNew(env, device, `${device.device_id}:block-placement-ending:${device.block_reminder_id}:${device.block_reminder_end_date}`, 'Block Placement Ends Today', `${device.block_reminder_label} placement ends today (${endDate}), and no later department has been added. Open the Block Posting Logbook to add the next placement.`, `${DEFAULT_ALLOWED_ORIGIN}/block-posting`);
  }
  const nightlyReminderMinute = parseReminderTime(device.nightly_reminder_time || '23:30');
  const currentMinute = clock.hour * 60 + clock.minute;
  const nightlyWindow = isWithinNightlyWindow(currentMinute, nightlyReminderMinute);
  const nightlyDate = nightlyScheduleDate(clock.date, currentMinute);
  const scheduleDate = clock.date;
  const rows = await env.DB.prepare(
    `SELECT occurrence_id as id, device_id, local_date as localDate,
      start_minute as startMinute, end_minute as endMinute, subject_label as subjectLabel,
      category, needs_attention as needsAttention, attention_level as attentionLevel,
      attendance_marked as attendanceMarked,
      status,
      is_final_for_subject as isFinalForSubject
     FROM occurrences WHERE device_id = ?1 AND local_date >= ?2
     ORDER BY local_date ASC, start_minute ASC`,
  ).bind(device.device_id, scheduleDate).all<OccurrenceRow>();
  const allOccurrences = rows.results || [];
  const occurrences = allOccurrences.filter(item => item.localDate === scheduleDate);
  const nightlyOccurrences = allOccurrences;
  const url = DEFAULT_ALLOWED_ORIGIN;

  if (nightlyWindow) {
    const future = nightlyOccurrences.filter(item => item.localDate === nightlyDate && item.status === 'unmarked' && (nightlyDate !== clock.date || item.startMinute > currentMinute));
    const mustAttend = device.midnight_need_attention ? future.filter(item => item.attentionLevel === 'mustAttend') : [];
    const needAttention = device.need_attention_subjects ? future.filter(item => item.attentionLevel === 'needAttention') : [];
    const timedFuture = future.filter(item => item.category !== 'block');
    const finalClasses = device.final_class_today ? timedFuture.filter(item => item.isFinalForSubject) : [];
    const first = device.first_class_today && timedFuture.length > 0 ? timedFuture[0] : null;
    const digest = device.all_scheduled_digest && timedFuture.length > 0 ? timedFuture : [];

    const safeToMiss = device.safe_to_miss ? future.filter(item => item.attentionLevel === 'safeToMiss') : [];
    if (mustAttend.length > 0 || needAttention.length > 0 || safeToMiss.length > 0) {
      const parts: string[] = [];
      if (mustAttend.length > 0) parts.push(`Must Attend: ${listNames(mustAttend)}`);
      if (needAttention.length > 0) parts.push(`Need Attention: ${listNames(needAttention)}`);
      if (safeToMiss.length > 0) parts.push(`Safe to Miss: ${listNames(safeToMiss)}`);
      await deliverIfNew(env, device, `${device.device_id}:risk-midnight:${nightlyDate}`, 'Attendance & Risk Reminder', parts.join('\n'), url);
    }

    if (finalClasses.length > 0 || first || digest.length > 0) {
      const parts: string[] = [];
      if (first) parts.push(`First Upcoming: ${cleanLabel(first.subjectLabel, first.category)} at ${formatMinute(first.startMinute)}`);
      if (digest.length > 0) parts.push(`All Upcoming: ${listNames(digest)}`);
      if (finalClasses.length > 0) parts.push(`Last Planned: ${listNames(finalClasses)}`);
      await deliverIfNew(env, device, `${device.device_id}:schedule-midnight:${nightlyDate}`, 'Upcoming Classes', parts.join('\n'), url);
    }
  }

  if (scheduleDate === clock.date && device.unmarked_attendance_today && isWithinFiveMinuteWindow(currentMinute, 22 * 60)) {
    const unmarked = occurrences.filter(item => item.startMinute < currentMinute && item.status === 'unmarked');
    if (unmarked.length > 0) {
      await deliverIfNew(env, device, `${device.device_id}:unmarked:${clock.date}`, 'Attendance Still Unmarked', `${unmarked.length} Class${unmarked.length === 1 ? '' : 'es'} from today still need an attendance status: ${listNames(unmarked)}.`, url);
    }
  }

  if (device.pre_class_need_attention) {
    const due = occurrences.filter(item => item.category !== 'block' && isBeforeClassDue(currentMinute, item.startMinute, device.lead_minutes) && item.status === 'unmarked');
    const dueMust = due.filter(item => item.attentionLevel === 'mustAttend');
    const dueNeed = device.need_attention_subjects ? due.filter(item => item.attentionLevel === 'needAttention') : [];
    const dueSafe = device.safe_to_miss ? due.filter(item => item.attentionLevel === 'safeToMiss') : [];
    for (const item of dueMust) {
      const details = leadReminderDetails(item);
      await deliverIfNew(env, device, `${device.device_id}:before-must:${clock.date}:${item.id}:${device.lead_minutes}`, details.title, `${cleanLabel(item.subjectLabel, item.category)} starts in ${device.lead_minutes} minutes.\n${details.description}`, url);
    }
    for (const item of dueNeed) {
      const details = leadReminderDetails(item);
      await deliverIfNew(env, device, `${device.device_id}:before-attention:${clock.date}:${item.id}:${device.lead_minutes}`, details.title, `${cleanLabel(item.subjectLabel, item.category)} starts in ${device.lead_minutes} minutes.\n${details.description}`, url);
    }
    for (const item of dueSafe) {
      const details = leadReminderDetails(item);
      await deliverIfNew(env, device, `${device.device_id}:before-safe:${clock.date}:${item.id}:${device.lead_minutes}`, details.title, `${cleanLabel(item.subjectLabel, item.category)} starts in ${device.lead_minutes} minutes.\n${details.description}`, url);
    }
  }
}

async function runScheduled(env: Env, scheduledAt: number): Promise<void> {
  const devices = await env.DB.prepare(
    `SELECT device_id, subscription_json, timezone, notifications_enabled,
            midnight_need_attention, final_class_today, first_class_today,
      pre_class_need_attention, all_scheduled_digest, lead_minutes, nightly_reminder_time,
            need_attention_subjects, safe_to_miss, unmarked_attendance_today,
            app_version, app_build_revision, update_available,
            block_placement_reminder_enabled, block_reminder_id, block_reminder_date,
            block_reminder_end_date, block_reminder_label
      FROM devices WHERE notifications_enabled = 1 AND expires_at > ?1`,
  ).bind(new Date(scheduledAt).toISOString()).all<DeviceRow>();
  for (const device of devices.results || []) {
    try {
      try {
        await sendManualUpdateAvailable(env, device, device.app_version, device.app_build_revision, Boolean(device.update_available));
      } catch (cause) {
        console.error('Update notification delivery failed', device.device_id, cause instanceof Error ? cause.message : 'unknown_error');
      }
      await processDevice(env, device, scheduledAt);
    } catch (cause) {
      console.error('Reminder processing failed', device.device_id, cause instanceof Error ? cause.message : 'unknown_error');
    }
  }
  await env.DB.prepare('DELETE FROM deliveries WHERE sent_at < ?1').bind(new Date(scheduledAt - 60 * 86_400_000).toISOString()).run();
  await env.DB.prepare('DELETE FROM occurrences WHERE device_id IN (SELECT device_id FROM devices WHERE expires_at <= ?1)').bind(new Date(scheduledAt).toISOString()).run();
  await env.DB.prepare('DELETE FROM devices WHERE expires_at <= ?1').bind(new Date(scheduledAt).toISOString()).run();
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = allowedOrigin(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-allow-methods': 'POST, DELETE, OPTIONS',
      'access-control-max-age': '86400',
      'vary': 'Origin',
    } });
    const url = new URL(request.url);
    if (url.pathname === '/v1/device/reminder-state' && request.method === 'POST') return syncDevice(request, env);
    if (url.pathname === '/v1/device/reminder-state' && request.method === 'DELETE') return deleteDevice(request, env);
    return error('not_found', 404, origin);
  },
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await runScheduled(env, controller.scheduledTime);
  },
};

export const __test = {
  localClock,
  validatePayload,
  isValidBlockPlacementReminder,
  isValidOccurrence,
  isValidTimezone,
  isValidNightlyReminderTime,
  isBeforeClassDue,
  formatMinute,
  isWithinFiveMinuteWindow,
  isWithinNightlyWindow,
  parseReminderTime,
  cleanLabel,
  nightlyScheduleDate,
  processDevice,
  buildNotificationData,
  compareVersions,
  isManualUpdateAvailable,
  sendManualUpdateAvailable,
};
