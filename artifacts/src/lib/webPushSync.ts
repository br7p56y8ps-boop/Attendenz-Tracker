import { useEffect, type ReactNode } from 'react';
import {
  DAY_ABBRS,
  useCustomData,
  type CustomSubject,
  type CustomWard,
  type UserAddedSubject,
} from '@/contexts/CustomDataContext';
import {
  getAcademicAttendanceKey,
  getSGTKey,
  getWardAttendanceKey,
  useAttendance,
  type AttendanceData,
} from '@/contexts/AttendanceContext';
import {
  getDirectPushSubscription,
  getDeviceId,
  getDeviceToken,
  getNotificationPermission,
  getNotificationPreferences,
  recoverDirectPushSubscription,
  getPushServiceConfig,
  getSystemNotificationsEnabled,
  NOTIFICATION_SETTINGS_CHANGED_EVENT,
  type DirectPushSubscription,
  type NotificationPreferences,
} from '@/lib/webPush';
import { APP_VERSION, BUILD_REVISION } from '@/lib/appVersion';
import { useBlockPosting, getNextBlockPlacementReminder, getBlockPlannedSessions, blockAttendanceKey, calculateBlockProgress, BLOCK_POSTING_DEPARTMENTS, type BlockPostingConfig, type BlockPostingAttendance } from '@/contexts/BlockPostingContext';
import {
  parseRangeToMinutes,
  getPresetAcademicSessionId,
  getPresetWardSessionId,
  getScheduleRowSessionId,
  getCustomSubjectSessionId,
} from '@/lib/utils';

const { serviceUrl: SERVICE_URL, vapidPublicKey: VAPID_PUBLIC_KEY } = getPushServiceConfig();
const HORIZON_DAYS = 21;
const MAX_OCCURRENCES = 500;
const SYNC_STATUS_KEY = 'att_a1_reminder_sync_status_v1';
export const REMINDER_SYNC_STATUS_CHANGED_EVENT = 'attendenz:reminder-sync-status-changed';

export type ReminderSyncStatus =
  | { state: 'not-configured' | 'offline' | 'waiting-for-permission' | 'subscription-missing' | 'error'; at?: string; details?: string }
  | { state: 'synced'; at: string; occurrenceCount?: number };

export type ReminderRegistrationDiagnostics = {
  productionOrigin: boolean;
  serviceConfigured: boolean;
  permission: ReturnType<typeof getNotificationPermission>;
  systemEnabled: boolean;
  subscription: 'available' | 'missing' | 'not-applicable';
  sync: ReminderSyncStatus;
};

export function getReminderSyncStatus(): ReminderSyncStatus {
  if (typeof window === 'undefined') return { state: 'not-configured' };
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_STATUS_KEY) || 'null') as ReminderSyncStatus | null;
    if (parsed && typeof parsed.state === 'string') return parsed;
  } catch {}
  return { state: SERVICE_URL ? 'waiting-for-permission' : 'not-configured' };
}

function setReminderSyncStatus(status: ReminderSyncStatus): void {
  try { localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(status)); } catch {}
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(REMINDER_SYNC_STATUS_CHANGED_EVENT));
}

function maybeShowMissedNightlyReminder(payload: ReminderSyncPayload, occurrences: ReminderOccurrence[], previousSync: ReminderSyncStatus): void {
  if (typeof window === 'undefined') return;
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: payload.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value || '0';
  const localDate = `${get('year')}-${get('month')}-${get('day')}`;
  const currentMinute = Number(get('hour')) * 60 + Number(get('minute'));
  const [hour, minute] = payload.preferences.nightlyReminderTime.split(':').map(Number);
  const dueMinute = hour * 60 + minute;
  const elapsed = (currentMinute - dueMinute + 1440) % 1440;
  if (elapsed >= 180) return;
  const reminderDate = currentMinute >= dueMinute ? localDate : (() => {
    const previous = new Date(`${localDate}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    return previous.toISOString().slice(0, 10);
  })();
  const dueKey = `att_nightly_catchup_shown_${reminderDate}`;
  if (localStorage.getItem(dueKey) === 'true') return;
  const syncedAt = previousSync.state === 'synced' ? Date.parse(previousSync.at) : NaN;
  const dueAt = new Date(`${reminderDate}T00:00:00`).getTime() + dueMinute * 60_000;
  if (Number.isFinite(syncedAt) && syncedAt >= dueAt) return;
  const mustAttend = occurrences.filter(item => item.attentionLevel === 'mustAttend');
  const needAttention = occurrences.filter(item => item.attentionLevel === 'needAttention');
  const summary = mustAttend.length > 0
    ? `Missed nightly reminder: ${mustAttend.length} class${mustAttend.length === 1 ? '' : 'es'} need attendance protection.`
    : needAttention.length > 0
      ? `Missed nightly reminder: ${needAttention.length} subject${needAttention.length === 1 ? '' : 's'} need attention.`
      : 'A nightly reminder was missed while this device was unavailable.';
  localStorage.setItem(dueKey, 'true');
  void import('sonner').then(({ toast }) => toast.info(summary));
}

type ReminderCategory = 'academic' | 'clinical' | 'sgt' | 'ward' | 'block';

export type ReminderAttentionLevel = 'mustAttend' | 'needAttention' | 'safeToMiss' | 'onTrack' | 'neutral';
export type ReminderAttendanceStatus = 'unmarked' | 'attended' | 'missed' | 'off' | 'completed';

type ReminderOccurrence = {
  id: string;
  localDate: string;
  startMinute: number;
  endMinute: number;
  subjectLabel: string;
  category: ReminderCategory;
  needsAttention: boolean;
  attentionLevel: ReminderAttentionLevel;
  attendanceMarked: boolean;
  status: ReminderAttendanceStatus;
  isFinalForSubject: boolean;
};

type ReminderSyncPayload = {
  version: 3;
  appVersion: string;
  appBuildRevision: string;
  deviceId: string;
  deviceToken: string;
  subscription: DirectPushSubscription;
  timezone: string;
  notificationsEnabled: boolean;
  preferences: Pick<NotificationPreferences, 'needAttentionSummary' | 'needAttentionSubjects' | 'safeToMiss' | 'lastPlannedClassToday' | 'firstClassOfDay' | 'beforeClassWarnings' | 'allScheduledClasses' | 'unmarkedAttendanceToday' | 'updateAvailable' | 'blockPlacementReminder' | 'leadMinutes' | 'nightlyReminderTime'>;
  blockPlacementReminder?: { id: string; departmentName: string; endDate: string; reminderDate: string } | null;
  occurrences: ReminderOccurrence[];
};

function localDateString(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function dayAbbreviation(date: Date): string {
  return DAY_ABBRS[date.getDay()];
}

function parseTime(time: string): { startMinute: number; endMinute: number } | null {
  const range = parseRangeToMinutes(time);
  if (!range) return null;
  return { startMinute: range.start, endMinute: range.end };
}

function safeOccurrenceId(prefix: string, ...parts: Array<string | number>): string {
  return [prefix, ...parts].map(part => String(part).normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'item').join('-').slice(0, 120);
}

function isInVacation(date: string, periods?: Array<{ start: string; end: string }>): boolean {
  return Boolean(periods?.some(period => date >= period.start && date <= period.end));
}

function isWithinDates(date: string, startDate?: string, endDate?: string, periods?: Array<{ start: string; end: string }>): boolean {
  if (startDate && date < startDate) return false;
  if (endDate && date > endDate) return false;
  return !isInVacation(date, periods);
}

function isFinalOccurrence(
  localDate: string,
  rows: Array<{ day: string; time: string }>,
  endDate?: string,
  periods?: Array<{ start: string; end: string }>,
): boolean {
  if (!endDate) return false;
  const date = new Date(`${localDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  date.setDate(date.getDate() + 1);
  while (date <= end) {
    const nextDate = localDateString(date);
    if (isWithinDates(nextDate, undefined, endDate, periods) && rows.some(row => row.day === dayAbbreviation(date) && Boolean(parseTime(row.time)))) return false;
    date.setDate(date.getDate() + 1);
  }
  return true;
}

function isFinalDailyOccurrence(localDate: string, endDate: string, periods?: Array<{ start: string; end: string }>): boolean {
  const date = new Date(`${localDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  date.setDate(date.getDate() + 1);
  while (date <= end) {
    const nextDate = localDateString(date);
    if (isWithinDates(nextDate, undefined, endDate, periods)) return false;
    date.setDate(date.getDate() + 1);
  }
  return true;
}

function finalPlannedDate(
  planned: number,
  conducted: number,
  scheduledCount: (date: Date, localDate: string) => number,
): string | null {
  let remaining = planned - conducted;
  if (remaining <= 0) return null;
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  // Walk the complete planned sequence, rather than only the notification
  // horizon. The generous bound prevents malformed schedules looping forever.
  for (let offset = 0; offset < 3660; offset += 1) {
    const localDate = localDateString(date);
    const count = scheduledCount(date, localDate);
    if (count > 0) {
      remaining -= count;
      if (remaining <= 0) return localDate;
    }
    date.setDate(date.getDate() + 1);
  }
  return null;
}

function finalPlannedDateForSubject(
  planned: number,
  subjectName: string,
  subjectRegistry: ReturnType<typeof useCustomData>['subjectRegistry'],
  subjectAttendance: Record<string, AttendanceData>,
  wardAttendance: Record<string, AttendanceData>,
  finishedMap: Record<string, boolean>,
  scheduledCount: (date: Date, localDate: string) => number,
): string | null {
  const reference = subjectRegistry.find(item => item.name.trim().toLowerCase() === subjectName.trim().toLowerCase());
  if (!reference) return null;
  const key = subjectAttendanceKey(reference);
  const store = reference.kind === 'sgt' || reference.domain === 'academic' ? subjectAttendance : wardAttendance;
  const conducted = (store[key]?.attended || 0) + (store[key]?.missed || 0);
  if (finishedMap[key]) return null;
  return finalPlannedDate(planned, conducted, scheduledCount);
}

function rowsForSubject(subject: CustomSubject | UserAddedSubject): Array<{ day: string; time: string }> {
  if (subject.schedules?.length) {
    return subject.schedules.map(row => ({
      day: row.day,
      time: 'time' in row ? row.time : `${row.start}–${row.end}`,
    }));
  }
  const days = (subject.days || '').split(',').map(day => day.trim()).filter(Boolean);
  return days.map(day => ({ day, time: subject.time || '' }));
}

function attentionFor(
  attendance: AttendanceData | undefined,
  finished: boolean,
  planned: number,
  target: number,
): ReminderAttentionLevel {
  if (planned <= 0) return 'neutral';
  const attended = attendance?.attended || 0;
  const missed = attendance?.missed || 0;
  const conducted = attended + missed;
  if (finished || conducted >= planned) return 'neutral';
  if (conducted === 0) return 'mustAttend';
  const percentage = (attended / conducted) * 100;
  if (percentage < target) return 'mustAttend';
  if (percentage < target + 5) return 'needAttention';
  const projectedAfterMiss = (attended / (conducted + 1)) * 100;
  return projectedAfterMiss >= target ? 'safeToMiss' : 'onTrack';
}

function subjectAttendanceKey(reference: ReturnType<typeof useCustomData>['subjectRegistry'][number]): string {
  return reference.kind === 'sgt'
    ? getSGTKey(reference.id)
    : reference.domain === 'clinical'
      ? getWardAttendanceKey(reference.id)
      : getAcademicAttendanceKey(reference.id);
}

function subjectAttentionForReference(
  reference: ReturnType<typeof useCustomData>['subjectRegistry'][number] | undefined,
  subjectAttendance: Record<string, AttendanceData>,
  wardAttendance: Record<string, AttendanceData>,
  finishedMap: Record<string, boolean>,
  plannedFallback: number,
  target: number,
): ReminderAttentionLevel {
  if (!reference) return 'neutral';
  const attendanceKey = subjectAttendanceKey(reference);
  const attendanceStore = reference.kind === 'sgt' || reference.domain === 'academic' ? subjectAttendance : wardAttendance;
  return attentionFor(attendanceStore[attendanceKey], Boolean(finishedMap[attendanceKey]), reference.planned || plannedFallback, target);
}

function reminderKindLabel(reference: ReturnType<typeof useCustomData>['subjectRegistry'][number] | undefined, category: ReminderCategory): string {
  if (reference?.kind === 'integrated') return 'Integrated';
  if (reference?.kind === 'sgt' || category === 'sgt') return 'SGT';
  if (category === 'block') return 'Block';
  if (reference?.domain === 'clinical' || category === 'clinical' || category === 'ward') return 'Clinical';
  return 'Lecture';
}

function subjectDisplayLabel(name: string, reference: ReturnType<typeof useCustomData>['subjectRegistry'][number] | undefined, category: ReminderCategory): string {
  return `${name.replace(/\s+/g, ' ').trim().slice(0, 120)} (${reminderKindLabel(reference, category)})`;
}

function reminderFlags(level: ReminderAttentionLevel): { needsAttention: boolean; attentionLevel: ReminderAttentionLevel } {
  return { needsAttention: level === 'mustAttend' || level === 'needAttention', attentionLevel: level };
}

function attendanceKeyForName(name: string, subjectRegistry: ReturnType<typeof useCustomData>['subjectRegistry']): string {
  const reference = subjectRegistry.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase());
  return reference ? subjectAttendanceKey(reference) : '';
}

function selectionValue(selections: Record<string, string>, localDate: string, attendanceKey: string, sessionId?: string, label?: string): string | undefined {
  const normalizedSession = sessionId ? String(sessionId).toLowerCase() : '';
  const tokens = [attendanceKey, label].filter(Boolean).map(token => String(token).toLowerCase());
  for (const [key, value] of Object.entries(selections)) {
    if (!['attended', 'missed', 'off'].includes(value) || key.slice(0, 10) !== localDate) continue;
    const rest = key.slice(11).toLowerCase();
    if (normalizedSession && (rest === normalizedSession || rest.endsWith(`-${normalizedSession}`) || rest.endsWith(`_${normalizedSession}`))) return value;
    if (normalizedSession) continue;
    if (tokens.some(token => rest === token || rest.startsWith(`${token}-`) || rest.startsWith(`${token}_`))) return value;
  }
  return undefined;
}

function selectionIsMarked(selections: Record<string, string>, localDate: string, attendanceKey: string, sessionId?: string, label?: string): boolean {
  return selectionValue(selections, localDate, attendanceKey, sessionId, label) === 'attended' || selectionValue(selections, localDate, attendanceKey, sessionId, label) === 'missed';
}

function occurrenceStatus(
  selections: Record<string, string>,
  localDate: string,
  attendanceKey: string,
  sessionId: string | undefined,
  label: string | undefined,
  attendance: AttendanceData | undefined,
  finished: boolean,
  planned: number,
): ReminderAttendanceStatus {
  const selected = selectionValue(selections, localDate, attendanceKey, sessionId, label);
  if (selected === 'off') return 'off';
  if (selected === 'attended' || selected === 'missed') return selected;
  const conducted = (attendance?.attended || 0) + (attendance?.missed || 0);
  return finished || (planned > 0 && conducted >= planned) ? 'completed' : 'unmarked';
}

function subjectRowSessionId(subject: CustomSubject | UserAddedSubject, row: { day: string; time: string }): string {
  const raw = subject.schedules?.find(item => item.day === row.day && ('time' in item ? item.time === row.time : `${item.start}–${item.end}` === row.time));
  if (raw && 'start' in raw && raw.start && raw.end) {
    const isSGT = subject.subjectType === 'allied' && subject.parentName === 'Small Group Teaching';
    return isSGT ? `${subject.id}:${row.day}:${raw.start}:${raw.end}` : getScheduleRowSessionId(subject.id, row.day, `${raw.start}–${raw.end}`);
  }
  const isSGT = subject.subjectType === 'allied' && subject.parentName === 'Small Group Teaching';
  return isSGT ? getCustomSubjectSessionId(subject.id, row.day, row.time, true, subject.id) : getCustomSubjectSessionId(subject.id, row.day, row.time);
}

function hasCustomClinicalOrAcademicClass(
  localDate: string,
  day: string,
  customSubjects: CustomSubject[],
  customWards: CustomWard[],
): boolean {
  const hasClinicalOrAcademicClass = customSubjects.some(subject => {
    if (subject.subjectType === 'allied-parent') return false;
    if (!isWithinDates(localDate, subject.startDate, subject.endDate, subject.vacationPeriods)) return false;
    return rowsForSubject(subject).some(row => row.day === day && Boolean(parseTime(row.time)));
  });
  if (hasClinicalOrAcademicClass) return true;

  return customWards.some(ward =>
    isWithinDates(localDate, ward.startDate, ward.endDate, ward.vacationPeriods)
    && Boolean(parseTime(ward.morningTime || '') || parseTime(ward.eveningTime || ''))
  );
}

function isRoutineHoliday(
  subjectMode: ReturnType<typeof useCustomData>['subjectMode'],
  date: Date,
  localDate: string,
  day: string,
  customSubjects: CustomSubject[],
  customWards: CustomWard[],
): boolean {
  // Friday is a holiday only for the built-in 5th Year / Final Phase routine.
  if (subjectMode === 'preloaded') return date.getDay() === 5;
  // Other routines have a holiday when no Clinical or Academic class is scheduled.
  return !hasCustomClinicalOrAcademicClass(localDate, day, customSubjects, customWards);
}

function buildOccurrences(input: {
  subjectMode: ReturnType<typeof useCustomData>['subjectMode'];
  customSubjects: CustomSubject[];
  customWards: CustomWard[];
  userAddedSubjects: UserAddedSubject[];
  presetTimetable: ReturnType<typeof useCustomData>['presetTimetable'];
  presetWardSchedule: ReturnType<typeof useCustomData>['presetWardSchedule'];
  subjectRegistry: ReturnType<typeof useCustomData>['subjectRegistry'];
  subjects: Record<string, AttendanceData>;
  wards: Record<string, AttendanceData>;
  finishedMap: Record<string, boolean>;
  homeSelections: Record<string, string>;
  preferredPercentage: number;
  getSubjectPlannedTotal: (name: string) => number;
  getPresetWardTotalPlanned: (name: string) => number;
  getCustomWardTotalPlanned: (startDate: string, endDate: string, vacationPeriods?: Array<{ start: string; end: string }>) => number;
  getPresetSubjectDisplayName: (name: string) => string;
  getPresetWardDisplayName: (name: string) => string;
  blockConfig: BlockPostingConfig;
  blockAttendance: Record<string, BlockPostingAttendance>;
}): ReminderOccurrence[] {
  const occurrences: ReminderOccurrence[] = [];
  const seen = new Set<string>();
  const add = (item: ReminderOccurrence) => {
    if (occurrences.length >= MAX_OCCURRENCES) return;
    const key = `${item.localDate}|${item.category}|${item.id}|${item.startMinute}|${item.subjectLabel}`;
    if (seen.has(key)) return;
    seen.add(key);
    occurrences.push(item);
  };

  const today = new Date();
  const blockProgress = new Map(calculateBlockProgress(input.blockConfig, input.blockAttendance, input.subjectMode).map(item => [item.departmentId, item]));
  const departmentNames = new Map(BLOCK_POSTING_DEPARTMENTS.map(item => [item.id, item.name]));
  const horizonEnd = new Date(today);
  horizonEnd.setDate(horizonEnd.getDate() + HORIZON_DAYS - 1);
  const todayKey = localDateString(today);
  const horizonEndKey = localDateString(horizonEnd);
  for (const placement of (input.blockConfig.logbookEnabled ? input.blockConfig.placements : [])) {
    const progress = blockProgress.get(placement.departmentId);
    const departmentName = departmentNames.get(placement.departmentId) || 'Department';
    for (const session of getBlockPlannedSessions(placement, input.subjectMode)) {
      if (session.date < todayKey || session.date > horizonEndKey) continue;
      const mark = input.blockAttendance[blockAttendanceKey(placement.id, session.date, session.kind)];
      const status: ReminderAttendanceStatus = mark?.status === 'attended' ? 'attended' : mark?.status === 'missed' ? 'missed' : mark?.status === 'off' ? 'off' : 'unmarked';
      const level = attentionFor(progress ? { attended: progress.attended, missed: progress.missed } : undefined, false, progress?.planned || 0, input.preferredPercentage);
      add({
        id: safeOccurrenceId('block', placement.id, session.date, session.kind),
        localDate: session.date,
        startMinute: 0,
        endMinute: 1440,
        subjectLabel: `${departmentName}${session.kind === 'roster-duty' ? ' · Roster Duty' : ''} (Block)`,
        category: 'block',
        needsAttention: level === 'mustAttend' || level === 'needAttention',
        attentionLevel: level,
        attendanceMarked: status !== 'unmarked',
        status,
        isFinalForSubject: false,
      });
    }
  }

  for (let offset = 0; offset < HORIZON_DAYS; offset += 1) {
    const date = new Date(today);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + offset);
    const localDate = localDateString(date);
    const day = dayAbbreviation(date);
    if (isRoutineHoliday(input.subjectMode, date, localDate, day, input.customSubjects, input.customWards)) continue;

    if (input.subjectMode === 'custom') {
      for (const subject of input.customSubjects) {
        if (subject.subjectType === 'allied-parent' || !isWithinDates(localDate, subject.startDate, subject.endDate, subject.vacationPeriods)) continue;
        if (subject.subjectType === 'allied' && subject.parentName === 'Small Group Teaching') {
          const sgtKey = getSGTKey(subject.id);
          const conducted = (input.subjects[sgtKey]?.attended || 0) + (input.subjects[sgtKey]?.missed || 0);
          if (input.finishedMap[sgtKey] || subject.plannedClasses <= conducted) continue;
        }
        const registryItem = input.subjectRegistry.find(item => item.id === subject.id);
        const domain = registryItem?.domain || (subject.category?.toLowerCase().includes('clinical') ? 'clinical' : 'academic');
        const category: ReminderCategory = registryItem?.kind === 'sgt' ? 'sgt' : domain === 'clinical' ? 'clinical' : 'academic';
        const planned = registryItem?.planned ?? subject.plannedClasses;
        const label = subjectDisplayLabel(subject.name, registryItem, category);
        const subjectRows = rowsForSubject(subject);
        const finalPlanned = finalPlannedDateForSubject(planned, subject.name, input.subjectRegistry, input.subjects, input.wards, input.finishedMap, (date, dateString) => isWithinDates(dateString, subject.startDate, subject.endDate, subject.vacationPeriods) ? subjectRows.filter(row => row.day === dayAbbreviation(date) && Boolean(parseTime(row.time))).length : 0);
        for (const row of rowsForSubject(subject)) {
          if (row.day !== day) continue;
          const parsed = parseTime(row.time);
          if (!parsed) continue;
          add({
            id: safeOccurrenceId('custom', subject.id, localDate, parsed.startMinute),
            localDate,
            startMinute: parsed.startMinute,
            endMinute: parsed.endMinute,
            attendanceMarked: selectionIsMarked(input.homeSelections, localDate, registryItem ? subjectAttendanceKey(registryItem) : attendanceKeyForName(subject.name, input.subjectRegistry), subjectRowSessionId(subject, row), subject.name),
            status: occurrenceStatus(input.homeSelections, localDate, registryItem ? subjectAttendanceKey(registryItem) : attendanceKeyForName(subject.name, input.subjectRegistry), subjectRowSessionId(subject, row), subject.name, registryItem && (registryItem.kind === 'sgt' || registryItem.domain === 'academic') ? input.subjects[subjectAttendanceKey(registryItem)] : registryItem ? input.wards[subjectAttendanceKey(registryItem)] : undefined, Boolean(registryItem && input.finishedMap[subjectAttendanceKey(registryItem)]), planned),
            subjectLabel: label,
            category,
            ...reminderFlags(subjectAttentionForReference(registryItem, input.subjects, input.wards, input.finishedMap, planned, input.preferredPercentage)),
            isFinalForSubject: isFinalOccurrence(localDate, subjectRows, subject.endDate, subject.vacationPeriods) || finalPlanned === localDate,
          });
        }
      }

      for (const ward of input.customWards) {
        if (!isWithinDates(localDate, ward.startDate, ward.endDate, ward.vacationPeriods)) continue;
        const finalPlanned = finalPlannedDateForSubject(input.getCustomWardTotalPlanned(ward.startDate, ward.endDate, ward.vacationPeriods), ward.name, input.subjectRegistry, input.subjects, input.wards, input.finishedMap, (_date, dateString) => isWithinDates(dateString, ward.startDate, ward.endDate, ward.vacationPeriods) ? [ward.morningTime, ward.eveningTime].filter(time => Boolean(parseTime(time || ''))).length : 0);
        for (const [slot, time] of [['morning', ward.morningTime], ['evening', ward.eveningTime]] as const) {
          const parsed = parseTime(time || '');
          if (!parsed) continue;
          add({
            id: safeOccurrenceId('custom-ward', ward.id, localDate, slot, parsed.startMinute),
            localDate,
            startMinute: parsed.startMinute,
            endMinute: parsed.endMinute,
            attendanceMarked: selectionIsMarked(input.homeSelections, localDate, attendanceKeyForName(ward.name, input.subjectRegistry), slot === 'morning' ? 'custom-ward-am' : 'custom-ward-pm', ward.name),
            status: occurrenceStatus(input.homeSelections, localDate, attendanceKeyForName(ward.name, input.subjectRegistry), slot === 'morning' ? 'custom-ward-am' : 'custom-ward-pm', ward.name, input.wards[attendanceKeyForName(ward.name, input.subjectRegistry)], Boolean(input.finishedMap[attendanceKeyForName(ward.name, input.subjectRegistry)]), input.getCustomWardTotalPlanned(ward.startDate, ward.endDate, ward.vacationPeriods)),
            subjectLabel: subjectDisplayLabel(ward.name, input.subjectRegistry.find(item => item.id === ward.id), 'ward'),
            category: 'ward',
            ...reminderFlags(subjectAttentionForReference(input.subjectRegistry.find(item => item.id === ward.id), input.subjects, input.wards, input.finishedMap, input.getCustomWardTotalPlanned(ward.startDate, ward.endDate, ward.vacationPeriods), input.preferredPercentage)),
            isFinalForSubject: isFinalDailyOccurrence(localDate, ward.endDate, ward.vacationPeriods) || finalPlanned === localDate,
          });
        }
      }
    } else {
      const slots = input.presetTimetable[date.getDay()] || [];
      for (const slot of slots) {
        if (slot.type === 'ward' || slot.type === 'ward_replacement') continue;
        const parsed = parseTime(slot.time);
        if (!parsed) continue;
        for (const name of slot.subjects || []) {
          const label = input.getPresetSubjectDisplayName(name);
          const registryItem = input.subjectRegistry.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase() && (slot.type === 'integrated' ? item.kind === 'integrated' : item.kind === 'preset-academic'))
            || input.subjectRegistry.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase());
          const category: ReminderCategory = registryItem?.kind === 'sgt' ? 'sgt' : registryItem?.domain === 'clinical' ? 'clinical' : 'academic';
          const displayLabel = subjectDisplayLabel(label, registryItem, category);
          const finalPlanned = finalPlannedDateForSubject(registryItem?.planned ?? input.getSubjectPlannedTotal(name), name, input.subjectRegistry, input.subjects, input.wards, input.finishedMap, (candidateDate) => (input.presetTimetable[candidateDate.getDay()] || []).filter(candidate => candidate.type !== 'ward' && candidate.type !== 'ward_replacement' && (candidate.subjects || []).some(subjectName => subjectName.trim().toLowerCase() === name.trim().toLowerCase()) && Boolean(parseTime(candidate.time))).length);
          add({
            id: safeOccurrenceId('preset', attendanceKeyForName(name, input.subjectRegistry), localDate, parsed.startMinute, name),
            localDate,
            startMinute: parsed.startMinute,
            endMinute: parsed.endMinute,
            attendanceMarked: selectionIsMarked(input.homeSelections, localDate, registryItem ? subjectAttendanceKey(registryItem) : attendanceKeyForName(name, input.subjectRegistry), getPresetAcademicSessionId(input.presetTimetable[date.getDay()]?.indexOf(slot) ?? 0, slot.subjects?.indexOf(name) ?? 0), label),
            status: occurrenceStatus(input.homeSelections, localDate, registryItem ? subjectAttendanceKey(registryItem) : attendanceKeyForName(name, input.subjectRegistry), getPresetAcademicSessionId(input.presetTimetable[date.getDay()]?.indexOf(slot) ?? 0, slot.subjects?.indexOf(name) ?? 0), label, registryItem && (registryItem.kind === 'sgt' || registryItem.domain === 'academic') ? input.subjects[subjectAttendanceKey(registryItem)] : registryItem ? input.wards[subjectAttendanceKey(registryItem)] : undefined, Boolean(registryItem && input.finishedMap[subjectAttendanceKey(registryItem)]), registryItem?.planned ?? input.getSubjectPlannedTotal(name)),
            subjectLabel: displayLabel,
            category,
            ...reminderFlags(subjectAttentionForReference(registryItem, input.subjects, input.wards, input.finishedMap, registryItem?.planned ?? input.getSubjectPlannedTotal(name), input.preferredPercentage)),
            isFinalForSubject: finalPlanned === localDate,
          });
        }
      }

      for (const subject of input.userAddedSubjects) {
        if (subject.subjectType !== 'allied' || subject.parentName !== 'Small Group Teaching') continue;
        if (!isWithinDates(localDate, subject.startDate, subject.endDate, subject.vacationPeriods)) continue;
        const sgtKey = getSGTKey(subject.id);
        const conducted = (input.subjects[sgtKey]?.attended || 0) + (input.subjects[sgtKey]?.missed || 0);
        if (input.finishedMap[sgtKey] || subject.plannedClasses <= conducted) continue;
        const subjectRows = rowsForSubject(subject);
        const finalPlanned = finalPlannedDateForSubject(subject.plannedClasses, subject.name, input.subjectRegistry, input.subjects, input.wards, input.finishedMap, (candidateDate, candidateLocalDate) => isWithinDates(candidateLocalDate, subject.startDate, subject.endDate, subject.vacationPeriods) ? subjectRows.filter(row => row.day === dayAbbreviation(candidateDate) && Boolean(parseTime(row.time))).length : 0);
        for (const row of rowsForSubject(subject)) {
          if (row.day !== day) continue;
          const parsed = parseTime(row.time);
          if (!parsed) continue;
          add({
            id: safeOccurrenceId('preset-sgt', subject.id, localDate, parsed.startMinute),
            localDate,
            startMinute: parsed.startMinute,
            endMinute: parsed.endMinute,
            attendanceMarked: selectionIsMarked(input.homeSelections, localDate, sgtKey, subjectRowSessionId(subject, row), subject.name),
            status: occurrenceStatus(input.homeSelections, localDate, sgtKey, subjectRowSessionId(subject, row), subject.name, input.subjects[sgtKey], Boolean(input.finishedMap[sgtKey]), subject.plannedClasses),
            subjectLabel: subjectDisplayLabel(subject.name, input.subjectRegistry.find(item => item.id === subject.id), 'sgt'),
            category: 'sgt',
            ...reminderFlags(subjectAttentionForReference(input.subjectRegistry.find(item => item.id === subject.id), input.subjects, input.wards, input.finishedMap, subject.plannedClasses, input.preferredPercentage)),
            isFinalForSubject: isFinalOccurrence(localDate, subjectRows, subject.endDate, subject.vacationPeriods) || finalPlanned === localDate,
          });
        }
      }

      for (const ward of input.presetWardSchedule) {
        if (localDate < ward.start || localDate > ward.end || isInVacation(localDate, ward.vacationPeriods)) continue;
        const finalPlanned = finalPlannedDateForSubject(input.getPresetWardTotalPlanned(ward.ward), ward.ward, input.subjectRegistry, input.subjects, input.wards, input.finishedMap, (_date, dateString) => dateString >= ward.start && dateString <= ward.end && !isInVacation(dateString, ward.vacationPeriods) ? [ward.morningTime, ward.eveningTime].filter(time => Boolean(parseTime(time || ''))).length : 0);
        for (const [slot, time] of [['morning', ward.morningTime], ['evening', ward.eveningTime]] as const) {
          const parsed = parseTime(time || '');
          if (!parsed) continue;
          add({
            id: safeOccurrenceId('preset-ward', attendanceKeyForName(ward.ward, input.subjectRegistry), localDate, slot, parsed.startMinute),
            localDate,
            startMinute: parsed.startMinute,
            endMinute: parsed.endMinute,
            attendanceMarked: selectionIsMarked(input.homeSelections, localDate, attendanceKeyForName(ward.ward, input.subjectRegistry), getPresetWardSessionId((input.presetTimetable[date.getDay()] || []).findIndex(candidate => candidate.type === (slot === 'morning' ? 'ward' : 'ward_replacement'))), input.getPresetWardDisplayName(ward.ward)),
            status: occurrenceStatus(input.homeSelections, localDate, attendanceKeyForName(ward.ward, input.subjectRegistry), getPresetWardSessionId((input.presetTimetable[date.getDay()] || []).findIndex(candidate => candidate.type === (slot === 'morning' ? 'ward' : 'ward_replacement'))), input.getPresetWardDisplayName(ward.ward), input.wards[attendanceKeyForName(ward.ward, input.subjectRegistry)], Boolean(input.finishedMap[attendanceKeyForName(ward.ward, input.subjectRegistry)]), input.getPresetWardTotalPlanned(ward.ward)),
            subjectLabel: subjectDisplayLabel(input.getPresetWardDisplayName(ward.ward), input.subjectRegistry.find(item => item.name.trim().toLowerCase() === ward.ward.trim().toLowerCase() && item.kind === 'preset-ward'), 'ward'),
            category: 'ward',
            ...reminderFlags(subjectAttentionForReference(input.subjectRegistry.find(item => item.name.trim().toLowerCase() === ward.ward.trim().toLowerCase() && item.kind === 'preset-ward'), input.subjects, input.wards, input.finishedMap, input.getPresetWardTotalPlanned(ward.ward), input.preferredPercentage)),
            isFinalForSubject: isFinalDailyOccurrence(localDate, ward.end, ward.vacationPeriods) || finalPlanned === localDate,
          });
        }
      }
    }
  }

  const finalCandidates = new Map<string, ReminderOccurrence[]>();
  for (const occurrence of occurrences) {
    if (!occurrence.isFinalForSubject) continue;
    const key = `${occurrence.category}|${occurrence.subjectLabel.trim().toLowerCase()}`;
    const list = finalCandidates.get(key) || [];
    list.push(occurrence);
    finalCandidates.set(key, list);
  }
  for (const candidates of finalCandidates.values()) {
    // Planned-count logic can flag more than one future row. The actual final
    // occurrence is the latest scheduled one, not the first upcoming class.
    const chosen = candidates.reduce((latest, item) =>
      item.localDate > latest.localDate || (item.localDate === latest.localDate && item.startMinute > latest.startMinute) ? item : latest);
    for (const item of candidates) item.isFinalForSubject = item.id === chosen.id;
  }

  return occurrences.sort((a, b) => a.localDate.localeCompare(b.localDate) || a.startMinute - b.startMinute || a.subjectLabel.localeCompare(b.subjectLabel));
}

async function syncReminderState(payload: ReminderSyncPayload): Promise<void> {
  if (!SERVICE_URL || !VAPID_PUBLIC_KEY) {
    setReminderSyncStatus({ state: 'not-configured' });
    return;
  }
  if (!navigator.onLine) {
    setReminderSyncStatus({ state: 'offline', at: new Date().toISOString() });
    return;
  }
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${SERVICE_URL}/v1/device/reminder-state`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${payload.deviceToken}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const responseBody = await response.json().catch(() => null) as { error?: string; occurrenceCount?: number } | null;
    if (!response.ok) {
      setReminderSyncStatus({ state: 'error', at: new Date().toISOString(), details: responseBody?.error || `http_${response.status}` });
      return;
    }
    const previousSync = getReminderSyncStatus();
    setReminderSyncStatus({ state: 'synced', at: new Date().toISOString(), occurrenceCount: responseBody?.occurrenceCount });
    maybeShowMissedNightlyReminder(payload, payload.occurrences, previousSync);
  } catch {
    setReminderSyncStatus({ state: 'error', at: new Date().toISOString() });
    // Reminder sync must never interrupt offline attendance use.
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function getReminderRegistrationDiagnostics(): Promise<ReminderRegistrationDiagnostics> {
  const productionOrigin = typeof window !== 'undefined' && window.location.origin === 'https://benz-attendance-tracker.pages.dev';
  const permission = getNotificationPermission();
  const systemEnabled = getSystemNotificationsEnabled();
  const serviceConfigured = Boolean(SERVICE_URL && VAPID_PUBLIC_KEY);
  const subscription = await getDirectPushSubscription() ? 'available' : 'missing';
  const currentSync = getReminderSyncStatus();
  if (!serviceConfigured && currentSync.state !== 'not-configured') {
    setReminderSyncStatus({ state: 'not-configured' });
  } else if (serviceConfigured && systemEnabled && permission === 'granted' && subscription === 'missing' && currentSync.state !== 'subscription-missing') {
    setReminderSyncStatus({ state: 'subscription-missing', at: new Date().toISOString(), details: 'diagnostic_check' });
  }
  return {
    productionOrigin,
    serviceConfigured,
    permission,
    systemEnabled,
    subscription,
    sync: getReminderSyncStatus(),
  };
}

export async function deleteRemoteDevice(): Promise<boolean> {
  if (!SERVICE_URL) return true;
  if (!navigator.onLine) return false;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${SERVICE_URL}/v1/device/reminder-state?deviceId=${encodeURIComponent(getDeviceId())}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${getDeviceToken()}` },
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function ReminderSyncProvider({ children }: { children: ReactNode }) {
  const custom = useCustomData();
  const attendance = useAttendance();
  const blockPosting = useBlockPosting();

  useEffect(() => {
    let alive = true;
    const sync = async () => {
      if (!alive || !custom.setupDone || !blockPosting.hydrated || !SERVICE_URL || !VAPID_PUBLIC_KEY) {
        if (custom.setupDone && (!SERVICE_URL || !VAPID_PUBLIC_KEY)) setReminderSyncStatus({ state: 'not-configured' });
        return;
      }
      if (!getSystemNotificationsEnabled()) {
        const removed = await deleteRemoteDevice();
        if (!removed && navigator.onLine) {
          setReminderSyncStatus({ state: 'error', at: new Date().toISOString(), details: 'remote_cleanup_failed' });
        } else {
          setReminderSyncStatus({ state: 'waiting-for-permission' });
        }
        return;
      }
      let subscription = await getDirectPushSubscription();
      if (!alive) return;
      if (!subscription) {
        if (getNotificationPermission() !== 'granted') {
          setReminderSyncStatus({ state: 'waiting-for-permission' });
          return;
        }
        const recovery = await recoverDirectPushSubscription();
        subscription = recovery === 'enabled' ? await getDirectPushSubscription() : null;
        if (!alive || !subscription) {
          setReminderSyncStatus({ state: 'subscription-missing', at: new Date().toISOString(), details: recovery });
          return;
        }
      }
      const preferences = getNotificationPreferences();
      const localToday = localDateString(new Date());
      const nextPlacementReminder = preferences.blockPlacementReminder ? getNextBlockPlacementReminder(blockPosting.config, localToday) : null;
      const payload: ReminderSyncPayload = {
        version: 3,
        appVersion: APP_VERSION,
        appBuildRevision: BUILD_REVISION,
        deviceId: getDeviceId(),
        deviceToken: getDeviceToken(),
        subscription,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        notificationsEnabled: getSystemNotificationsEnabled(),
        preferences: {
          needAttentionSummary: preferences.needAttentionSummary && preferences.attendanceGroupEnabled,
          needAttentionSubjects: preferences.needAttentionSubjects && preferences.attendanceGroupEnabled,
          safeToMiss: preferences.safeToMiss && preferences.attendanceGroupEnabled,
          lastPlannedClassToday: preferences.lastPlannedClassToday && preferences.dailyScheduleGroupEnabled,
          firstClassOfDay: preferences.firstClassOfDay && preferences.dailyScheduleGroupEnabled,
          beforeClassWarnings: preferences.beforeClassWarnings && preferences.attendanceGroupEnabled,
          allScheduledClasses: preferences.allScheduledClasses && preferences.dailyScheduleGroupEnabled,
          unmarkedAttendanceToday: preferences.unmarkedAttendanceToday && preferences.attendanceGroupEnabled,
          updateAvailable: preferences.updateAvailable && preferences.updatesGroupEnabled,
          blockPlacementReminder: preferences.blockPlacementReminder && blockPosting.config.logbookEnabled,
          leadMinutes: preferences.leadMinutes,
          nightlyReminderTime: preferences.nightlyReminderTime,
        },
        blockPlacementReminder: nextPlacementReminder && nextPlacementReminder.reminderDate >= localToday ? nextPlacementReminder : null,
        occurrences: buildOccurrences({
          subjectMode: custom.subjectMode,
          customSubjects: custom.customSubjects,
          customWards: custom.customWards,
          userAddedSubjects: custom.userAddedSubjects,
          presetTimetable: custom.presetTimetable,
          presetWardSchedule: custom.presetWardSchedule,
          subjectRegistry: custom.subjectRegistry,
          subjects: attendance.subjects,
          wards: attendance.wards,
          finishedMap: attendance.finishedMap,
          homeSelections: attendance.homeSelections,
          preferredPercentage: attendance.preferredPercentage,
          getSubjectPlannedTotal: custom.getSubjectPlannedTotal,
          getPresetWardTotalPlanned: custom.getPresetWardTotalPlanned,
          getCustomWardTotalPlanned: custom.getCustomWardTotalPlanned,
          getPresetSubjectDisplayName: custom.getPresetSubjectDisplayName,
          getPresetWardDisplayName: custom.getPresetWardDisplayName,
          blockConfig: blockPosting.config,
          blockAttendance: blockPosting.attendance,
        }),
      };
      await syncReminderState(payload);
    };

    void sync();
    const events = ['online', NOTIFICATION_SETTINGS_CHANGED_EVENT];
    events.forEach(event => window.addEventListener(event, sync));
    return () => {
      alive = false;
      events.forEach(event => window.removeEventListener(event, sync));
    };
  }, [
    attendance.finishedMap,
    attendance.preferredPercentage,
    attendance.subjects,
    attendance.wards,
    custom.customSubjects,
    custom.customWards,
    custom.presetTimetable,
    custom.presetWardSchedule,
    custom.setupDone,
    custom.subjectMode,
    custom.subjectRegistry,
    custom.userAddedSubjects,
    blockPosting.config,
    blockPosting.attendance,
    blockPosting.hydrated,
  ]);

  return children;
}

export const __test = { attentionFor, buildOccurrences, parseTime, selectionIsMarked, selectionValue, occurrenceStatus, subjectRowSessionId };
