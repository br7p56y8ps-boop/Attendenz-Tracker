import { Trash2, Sparkles, AlertCircle, Camera as SnapshotIcon, RefreshCw, Download, Send, FileText, Database, FileSpreadsheet, Info, Upload, Vibrate, Volume2, Bell, Type, Palette, PanelBottom, ClipboardCheck } from 'lucide-react';
import { createSnapshot, getSnapshots, restoreSnapshot, clearLocalCache, autoSnapshotOnLoad, exportDataAsJSON, importDataFromJSON, Snapshot, shareDataAsJSON } from '../utils/snapshotUtils';
import { assertBackupSize, validateBackupPayload, MAX_BACKUP_BYTES } from '../utils/dataTransferSecurity';
import React, { useRef, useState, useEffect } from 'react';
import { Layout } from '@/components/Layout';
import { StickySectionLabel } from '@/components/StickySectionLabel';
import { useAuth } from '@/contexts/AuthContext';
import { useAttendance, getSGTKey, getAcademicAttendanceKey, getWardAttendanceKey } from '@/contexts/AttendanceContext';
import { useCustomData } from '@/contexts/CustomDataContext';
import { useLocation } from 'wouter';
import { getActiveCurriculumName } from '@/lib/curriculumStore';
import { idbGet, idbSet, storageCommitChecked, storageSetItem, storageSetItemChecked, storageRemoveItemChecked, flushStorageWrites, PENDING_DELETE_ALL_KEY } from '@/lib/idb';
import { motion, AnimatePresence } from 'framer-motion';
import { cn, formatPercentage } from '@/lib/utils';
import { ACCENT_THEME_KEY, FONT_KEY, applyAccentTheme, applyFontPreference, applyThemePreference, readAccentTheme, readFontPreference, readThemePreference, type AccentTheme, type FontPreference, type ThemePreference } from '@/lib/theme';
import { readNavBarStyle, saveNavBarStyle, type NavBarStyle } from '@/lib/uiPreferences';
import { getSoundEnabled, getSoundStyle, getSoundVolume, getVibrationEnabled, getVibrationStyle, isVibrationSupported, setSoundEnabled, setSoundStyle, setSoundVolume, setVibrationEnabled, setVibrationStyle, triggerConfirmationFeedback, testConfirmationFeedback, type SoundStyle, type VibrationStyle } from '@/lib/feedback';
import { ModalSheet } from '@/components/ui/modal-sheet';
import { lockScroll, unlockScroll } from '@/lib/scrollLock';
import { APP_VERSION, BUILD_REVISION, LATEST_VERSION } from '@/lib/appVersion';
import { UpdateProgressSlider } from '@/utils/useUpdateFlow';
import { CATEGORIES, WARD_SUBJECTS, INTEGRATED_SUBJECTS } from '@/lib/constants';
import { generatePDFReport, generateExcelReport, generateCSVReport } from '@/lib/exportUtils';
import { BLOCK_POSTING_DEPARTMENTS, blockAttendanceKey, getBlockPlannedSessions, useBlockPosting } from '@/contexts/BlockPostingContext';
import { deleteRemoteDevice, getReminderRegistrationDiagnostics, getReminderSyncStatus, REMINDER_SYNC_STATUS_CHANGED_EVENT, type ReminderSyncStatus } from '@/lib/webPushSync';
import {
  disableDirectPush,
  enableDirectPush,
  getNotificationPermission,
  getNotificationPreferences,
  getSystemNotificationsEnabled,
  NOTIFICATION_SETTINGS_CHANGED_EVENT,
  setNotificationPreferences,
  notifyDataTransfer,
  notifyRestoreChange,
  type NotificationLeadMinutes,
  type NotificationPreferences,
} from '@/lib/webPush';
import maleStudentProfile from '@/assets/images/male_student_profile_1784286906428.jpg';
import femaleStudentProfile from '@/assets/images/female_student_profile_1784286920737.jpg';
import neutralStudentProfile from '@/assets/images/neutral_student_profile_1784286934617.jpg';

const SNAPSHOTS_KEY = 'attendenz_snapshots_v1';
const ORPHANED_RECORDS_KEY = 'attendance_tracker_orphaned_records';
function SettingToggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-primary/40', checked ? 'border-primary/70 bg-primary/80' : 'border-border bg-muted/60', disabled && 'cursor-not-allowed opacity-40')}>
      <span className={cn('h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200', checked ? 'translate-x-5' : 'translate-x-1')} />
    </button>
  );
}

function SettingRow({ icon, title, description, onClick, tone = 'primary' }: { icon: React.ReactNode; title: string; description?: string; onClick: () => void; tone?: 'primary' | 'blue' | 'violet' | 'amber' | 'emerald' | 'danger' }) {
  const toneClass = tone === 'danger' ? 'bg-destructive/10 text-destructive border-destructive/20' : tone === 'blue' ? 'bg-blue-500/10 text-blue-500 border-blue-500/20' : tone === 'violet' ? 'bg-violet-500/10 text-violet-500 border-violet-500/20' : tone === 'amber' ? 'bg-amber-500/10 text-amber-500 border-amber-500/20' : tone === 'emerald' ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : 'bg-primary/10 text-primary border-primary/20';
  return (
    <button type="button" onClick={onClick} className="w-full flex items-center justify-between gap-3 text-left p-3.5 sm:p-4 hover:bg-muted/30 transition-all cursor-pointer">
      <span className={cn('w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border', toneClass)}>{icon}</span>
      <span className="min-w-0 flex-1"><span className="block font-semibold text-xs text-foreground">{title}</span>{description && <span className="block text-[10px] text-muted-foreground mt-0.5">{description}</span>}</span>
    </button>
  );
}

type NotificationChildKey = 'needAttentionSummary' | 'needAttentionSubjects' | 'safeToMiss' | 'beforeClassWarnings' | 'unmarkedAttendanceToday' | 'lastPlannedClassToday' | 'firstClassOfDay' | 'allScheduledClasses' | 'manageChanges' | 'dataTransfer' | 'restoreChanges' | 'updateAvailable' | 'updateCompleted';

type PresetRestoreAction = 'academic-routine' | 'clinical-routine' | 'academic-data' | 'clinical-data' | 'academic-data-attendance' | 'clinical-data-attendance';
const PRESET_RESTORE_OPTIONS: Array<{ id: PresetRestoreAction; title: string; description: string }> = [
  { id: 'academic-routine', title: 'Restore Academic Routine', description: 'Restore class days to Attendenz app defaults.' },
  { id: 'academic-data', title: 'Restore Academic Data', description: 'Restore class days, planned totals, and subject names to Attendenz app defaults. Keep attendance.' },
  { id: 'academic-data-attendance', title: 'Restore Academic Data & Clear Attendance', description: 'Restore Attendenz app defaults and clear attendance for app-provided subjects.' },
  { id: 'clinical-routine', title: 'Restore Clinical Placement Durations', description: 'Restore placement dates to Attendenz app defaults.' },
  { id: 'clinical-data', title: 'Restore Clinical Data', description: 'Restore placement dates, planned totals, times, and names to Attendenz app defaults. Keep attendance.' },
  { id: 'clinical-data-attendance', title: 'Restore Clinical Data & Clear Attendance', description: 'Restore Attendenz app defaults and clear attendance for app-provided placements.' },
];
const PRESET_RESTORE_CONFIRMATIONS: Record<PresetRestoreAction, { title: string; message: string; button: string }> = {
  'academic-routine': {
    title: 'Restore Academic Routine?',
    message: 'This restores scheduled class days for app-provided Academic subjects to Attendenz app defaults. Your attendance and any subjects you added will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore Class Days',
  },
  'clinical-routine': {
    title: 'Restore Clinical Placement Durations?',
    message: 'This restores dates for app-provided Clinical placements to Attendenz app defaults. Your attendance, placement times, and any placements you added will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore Placement Dates',
  },
  'academic-data': {
    title: 'Restore Academic Data?',
    message: 'This restores class days, planned totals, and names for app-provided Academic subjects to Attendenz app defaults. Your attendance and any subjects you added will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore Academic Data',
  },
  'clinical-data': {
    title: 'Restore Clinical Data?',
    message: 'This restores dates, planned totals, times, and names for app-provided Clinical placements to Attendenz app defaults. Your attendance and any subjects or placements you added will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore Clinical Data',
  },
  'academic-data-attendance': {
    title: 'Restore Academic Data & Clear Attendance?',
    message: 'This restores class days, planned totals, and names for app-provided Academic subjects to Attendenz app defaults, then clears the attendance you marked for them. Any subjects you added and their attendance will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore & Clear Attendance',
  },
  'clinical-data-attendance': {
    title: 'Restore Clinical Data & Clear Attendance?',
    message: 'This restores dates, planned totals, times, and names for app-provided Clinical placements to Attendenz app defaults, then clears the attendance you marked for them. Any subjects or placements you added and their attendance will stay unchanged. A safety snapshot will be saved first and can be restored from Snapshots & Storage.',
    button: 'Restore & Clear Attendance',
  },
};

type NotificationChild = { key: NotificationChildKey; title: string; description: string };

function isValidNightlyReminderTime(value: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;
  const [hour, minute] = value.split(':').map(Number);
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 22 * 60 + 30 || totalMinutes <= 2 * 60;
}

const ATTENDANCE_REMINDER_CHILDREN: NotificationChild[] = [
  { key: 'needAttentionSummary', title: 'Must Attend Summary', description: 'Remote push during your nightly reminder window for must-attend classes.' },
  { key: 'beforeClassWarnings', title: 'Before-Class Warnings', description: 'Remote push before class using your selected lead time.' },
  { key: 'needAttentionSubjects', title: 'Need Attention Subjects', description: 'Remote push at night and before class for subjects needing attention.' },
  { key: 'safeToMiss', title: 'Safe to Miss a Class', description: 'Remote push before class with your selected lead time when missing is safe.' },
  { key: 'unmarkedAttendanceToday', title: 'Unmarked Attendance Today', description: 'Remote evening check for classes that still have no attendance status.' },
];
const DAILY_SCHEDULE_CHILDREN: NotificationChild[] = [
  { key: 'lastPlannedClassToday', title: 'Last Planned Class Upcoming', description: 'Remote nightly reminder for your last planned class coming up.' },
  { key: 'firstClassOfDay', title: 'First Upcoming Class', description: 'Remote nightly reminder for your first upcoming class.' },
  { key: 'allScheduledClasses', title: 'All Upcoming Classes', description: 'Remote nightly summary of your upcoming classes.' },
];
const ACTIVITY_CHILDREN: NotificationChild[] = [
  { key: 'manageChanges', title: 'Changes Made in Manage', description: 'Local in-app notification after a change in Manage is saved.' },
  { key: 'dataTransfer', title: 'Routine or App Data Transfer', description: 'Local in-app notification after routine or app data transfer completes.' },
  { key: 'restoreChanges', title: 'Restore Changes', description: 'Local notification after Academic or Clinical data is restored.' },
];

const UPDATE_CHILDREN: NotificationChild[] = [
  { key: 'updateAvailable', title: 'Update Available', description: 'Remote push notification to your device when a new app update is available.' },
  { key: 'updateCompleted', title: 'Update Completed', description: 'Local in-app notification after the app finishes updating.' },
];

function NotificationGroupCard({
  title,
  description,
  expanded,
  onExpand,
  children,
  extraContent,
  disabled,
  leadMinutes,
  onLeadMinutesChange,
  nightlyReminderTime,
  onNightlyReminderTimeChange,
  getChildChecked,
  onChildChange,
}: {
  title: string;
  description: string;
  expanded: boolean;
  onExpand: () => void;
  children: NotificationChild[];
  extraContent?: React.ReactNode;
  disabled: boolean;
  leadMinutes?: NotificationLeadMinutes;
  onLeadMinutesChange?: (value: NotificationLeadMinutes) => void;
  nightlyReminderTime?: string;
  onNightlyReminderTimeChange?: (value: string) => void;
  getChildChecked: (key: NotificationChildKey) => boolean;
  onChildChange: (key: NotificationChildKey, enabled: boolean) => void;
}) {
  return (
    <section className={cn('rounded-2xl border transition-colors', disabled ? 'border-border/40 bg-muted/10 opacity-60' : 'border-primary/25 bg-primary/[0.03]')}>
      <div className="flex items-center gap-2.5 p-3">
        <button type="button" onClick={onExpand} className="min-w-0 flex-1 text-left cursor-pointer" aria-expanded={expanded}>
          <span className="block text-xs font-bold text-foreground">{title}</span>
          <span className="block text-[10px] leading-relaxed text-muted-foreground mt-0.5">{description}</span>
        </button>
      </div>
      {expanded && (
        <div className="border-t border-border/40 px-3 pb-3 pt-2 space-y-2">
          {children.map(child => (
            <div key={child.key} className={cn('flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-background/50 p-2.5', disabled && 'opacity-50')}>
              <span className="min-w-0"><span className="block text-[11px] font-semibold text-foreground">{child.title}</span><span className="block text-[10px] leading-relaxed text-muted-foreground mt-0.5">{child.description}</span></span>
              <SettingToggle checked={getChildChecked(child.key)} onChange={value => onChildChange(child.key, value)} label={child.title} disabled={disabled} />
            </div>
          ))}
          {extraContent}
          {leadMinutes !== undefined && onLeadMinutesChange && (
            <label className={cn('flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-background/50 p-2.5', disabled && 'opacity-50')}>
              <span><span className="block text-[11px] font-semibold text-foreground">Warning Reminder Timing</span><span className="block text-[10px] leading-relaxed text-muted-foreground mt-0.5">Choose how early before a Class a lead-time reminder can arrive.</span></span>
              <select value={leadMinutes} onChange={event => onLeadMinutesChange(Number(event.target.value) as NotificationLeadMinutes)} disabled={disabled} className="shrink-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground">
                <option value={15}>15 Minutes</option><option value={30}>30 Minutes</option><option value={60}>60 Minutes</option>
              </select>
            </label>
          )}
          {nightlyReminderTime !== undefined && onNightlyReminderTimeChange && (
            <label className={cn('flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-background/50 p-2.5', disabled && 'opacity-50')}>
              <span><span className="block text-[11px] font-semibold text-foreground">Nightly Risk Reminder</span><span className="block text-[10px] leading-relaxed text-muted-foreground mt-0.5">Choose a time from 10:30 PM–2:00 AM. A time after midnight targets today’s schedule. This is separate from before-class warnings.</span></span>
              <input type="time" min="00:00" max="23:59" value={nightlyReminderTime} onChange={event => onNightlyReminderTimeChange(event.target.value)} disabled={disabled} aria-label="Nightly Risk Reminder time" className="shrink-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground" />
            </label>
          )}
        </div>
      )}
    </section>
  );
}

function notifySuccess(message: string): void {
  triggerConfirmationFeedback('success');
  import('sonner').then(({ toast }) => toast.success(message));
}
// Returns 1 if a>b, -1 if a<b, 0 if equal
function compareVersions(a: string, b: string): number {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

export default function Settings() {
  const { username, updateUsername, profileImage, updateProfileImage, isPersistentStorage, requestPersistentStorage } = useAuth();
  const [, setLocation] = useLocation();
  const blockPosting = useBlockPosting();
  const [logbookModeMessage, setLogbookModeMessage] = useState<boolean | null>(null);
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(username);
  const [identityKeyboardInset, setIdentityKeyboardInset] = useState(0);
  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setNameInput(username); }, [username]);
  useEffect(() => {
    if (!isEditingName) {
      setIdentityKeyboardInset(0);
      return;
    }
    const viewport = window.visualViewport;
    if (!viewport) return;
    const updateKeyboardInset = () => {
      const viewportDelta = window.innerHeight - viewport.height;
      const inset = viewportDelta > 120 ? Math.max(0, Math.round(viewportDelta - viewport.offsetTop)) : 0;
      setIdentityKeyboardInset(inset);
    };
    updateKeyboardInset();
    viewport.addEventListener('resize', updateKeyboardInset);
    viewport.addEventListener('scroll', updateKeyboardInset);
    return () => {
      viewport.removeEventListener('resize', updateKeyboardInset);
      viewport.removeEventListener('scroll', updateKeyboardInset);
    };
  }, [isEditingName]);
  const handleSaveName = () => { if (nameInput.trim()) updateUsername(nameInput.trim()); setIsEditingName(false); };
  const { subjects, wards, homeSelections, finishedMap, preferredPercentage, setPreferredPercentage, clearPresetAttendance } = useAttendance();
  const recordDashboardActivity = async (text: string, kind: string) => {
    try {
      const raw = await idbGet('att_dashboard_activity_v1');
      const entries = raw ? JSON.parse(raw) as Array<Record<string, unknown>> : [];
      await idbSet('att_dashboard_activity_v1', JSON.stringify([{ id: `activity-${Date.now()}`, text, kind, timestamp: Date.now() }, ...entries].slice(0, 50)));
      return true;
    } catch (error) {
      console.error('Dashboard activity persistence failed.', error);
      import('sonner').then(({ toast }) => toast.error('Could not save this activity to Today’s Activity.'));
      return false;
    }
  };
  const quarantineUnresolvedAttendance = (type: 'subject' | 'ward', name: string, data: unknown) => {
    try {
      const existing = JSON.parse(localStorage.getItem(ORPHANED_RECORDS_KEY) || '[]');
      const originalKey = type === 'ward' ? `ward-${name}` : name;
      if (existing.some((entry: any) => entry.type === type && entry.originalKey === originalKey)) return;
      const next = JSON.stringify([...existing, { originalKey, type, data: data ?? null }]);
      localStorage.setItem(ORPHANED_RECORDS_KEY, next);
      storageSetItem(ORPHANED_RECORDS_KEY, next);
    } catch {}
  };
  const { customSubjects, customWards, userAddedSubjects, presetWardSchedule, subjectMode, setWhatsNewOpen, getSubjectPlannedTotal, getPresetWardTotalPlanned, getCustomWardTotalPlanned, getSubjectIdByName, resetPresetAcademicRoutine, resetPresetWardPlacementDurations, restorePresetAcademicData, restorePresetClinicalData } = useCustomData();
  const canonicalAttendanceKey = (type: 'subject' | 'ward', id: string | undefined, name: string) => {
    if (id) return type === 'ward' ? getWardAttendanceKey(id) : getAcademicAttendanceKey(id);
    quarantineUnresolvedAttendance(type, name, null);
    return '';
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const [showDeleteDataDialog, setShowDeleteDataDialog] = useState(false);
  const [showRoutineResetMenu, setShowRoutineResetMenu] = useState(false);
  const [pendingRoutineReset, setPendingRoutineReset] = useState<PresetRestoreAction | null>(null);
  const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
  const [installedVersion] = useState<string>(() => {
    localStorage.setItem('att_app_version', APP_VERSION);
    return APP_VERSION;
  });

  const [, setPwaReady] = useState<boolean>(() => localStorage.getItem('att_pwa_update_ready') === 'true');
  const [serverVersion, setServerVersion] = useState<string>(() => localStorage.getItem('att_pwa_latest_version') || LATEST_VERSION);
  const [serverBuildRevision, setServerBuildRevision] = useState<string>(() => localStorage.getItem('att_pwa_latest_build_revision') || BUILD_REVISION);
  useEffect(() => {
    const syncPendingUpdate = () => {
      const pendingVersion = localStorage.getItem('att_pwa_latest_version');
      if (localStorage.getItem('att_pwa_update_ready') !== 'true' || !pendingVersion) return;
      setPwaReady(true);
      setServerVersion(pendingVersion);
      setServerBuildRevision(localStorage.getItem('att_pwa_latest_build_revision') || BUILD_REVISION);
    };
    syncPendingUpdate();
    const onReady = () => syncPendingUpdate();
    const onCleared = () => {
      setPwaReady(false);
      setServerVersion(APP_VERSION);
      setServerBuildRevision(BUILD_REVISION);
    };
    window.addEventListener('attendenz:update-ready', onReady);
    window.addEventListener('attendenz:update-cleared', onCleared);
    return () => {
      window.removeEventListener('attendenz:update-ready', onReady);
      window.removeEventListener('attendenz:update-cleared', onCleared);
    };
  }, []);
  const isUpdateAvailable = compareVersions(serverVersion, installedVersion) > 0
    || (serverVersion === installedVersion && serverBuildRevision !== BUILD_REVISION);
  const [updatePhase, setUpdatePhase] = useState<'none' | 'backing' | 'downloading' | 'installing' | 'completed'>('none');
  const [progressComplete, setProgressComplete] = useState(false);
  useEffect(() => { if (updatePhase === 'none') setProgressComplete(false); }, [updatePhase]);

  const [busy, setBusy] = useState<string | null>(null);
  const operationBusy = busy !== null;
  const [notificationPermission, setNotificationPermission] = useState<ReturnType<typeof getNotificationPermission>>(() => getNotificationPermission());
  const [systemNotificationsEnabled, setSystemNotificationsEnabledState] = useState(() => getSystemNotificationsEnabled());
  const [notificationPreferences, setNotificationPreferencesState] = useState<NotificationPreferences>(() => getNotificationPreferences());
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [reminderSyncStatus, setReminderSyncStatus] = useState<ReminderSyncStatus>(() => getReminderSyncStatus());
  const [reminderServiceConfigured, setReminderServiceConfigured] = useState(() => getReminderSyncStatus().state !== 'not-configured');
  const [notificationRecovery, setNotificationRecovery] = useState<{ title: string; message: string; action?: 'enable' | 'settings' } | null>(null);
  const [nightlyReminderNotice, setNightlyReminderNotice] = useState(false);
  const [expandedNotificationGroups, setExpandedNotificationGroups] = useState<Record<string, boolean>>({ attendance: false, dailySchedule: false, activity: false, updates: false });
  const [pendingPct, setPendingPct] = useState<number | null>(null);
  const [snapshotToRestore, setSnapshotToRestore] = useState<Snapshot | null>(null);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [snapshotMsg, setSnapshotMsg] = useState('');
  const [showSnapshotsList, setShowSnapshotsList] = useState(false);
  const [snapshotToDelete, setSnapshotToDelete] = useState<Snapshot | null>(null);
  const [restoreConfirmType, setRestoreConfirmType] = useState<'file' | 'transfer' | null>(null);

  const refreshNotificationState = async () => {
    setNotificationPermission(getNotificationPermission());
    setSystemNotificationsEnabledState(getSystemNotificationsEnabled());
    setNotificationPreferencesState(getNotificationPreferences());
    const diagnostics = await getReminderRegistrationDiagnostics();
    setReminderServiceConfigured(diagnostics.serviceConfigured);
    setReminderSyncStatus(getReminderSyncStatus());
  };

  useEffect(() => {
    void refreshNotificationState();
    const refresh = () => { void refreshNotificationState(); };
    window.addEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, refresh);
    window.addEventListener(REMINDER_SYNC_STATUS_CHANGED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, refresh);
      window.removeEventListener(REMINDER_SYNC_STATUS_CHANGED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const updateNotificationPreference = <K extends keyof NotificationPreferences>(key: K, value: NotificationPreferences[K]) => {
    if (key === 'nightlyReminderTime' && (typeof value !== 'string' || !isValidNightlyReminderTime(value))) {
      import('sonner').then(({ toast }) => toast.error('Choose a nightly reminder time from 10:30 PM through 2:00 AM.'));
      return;
    }
    const next = { ...notificationPreferences, [key]: value };
    setNotificationPreferencesState(next);
    setNotificationPreferences(next);
    if (key === 'nightlyReminderTime' && value !== notificationPreferences.nightlyReminderTime) setNightlyReminderNotice(true);
  };

  const notificationControlsDisabled = !reminderServiceConfigured || !systemNotificationsEnabled || notificationPermission !== 'granted';
  const updateNotificationToggle = (key: NotificationChildKey, enabled: boolean) => {
    updateNotificationPreference(key, enabled as NotificationPreferences[typeof key]);
    const child = [...ATTENDANCE_REMINDER_CHILDREN, ...DAILY_SCHEDULE_CHILDREN, ...ACTIVITY_CHILDREN, ...UPDATE_CHILDREN].find(item => item.key === key);
    notifySuccess(`${child?.title || 'Notification'} ${enabled ? 'enabled' : 'disabled'}`);
  };
  const toggleNotificationGroup = (group: 'attendance' | 'dailySchedule' | 'activity' | 'updates') => {
    setExpandedNotificationGroups(prev => ({ attendance: false, dailySchedule: false, activity: false, updates: false, [group]: !prev[group] }));
  };
  const enableSystemNotifications = async () => {
    if (notificationBusy) return;
    setNotificationBusy(true);
    try {
      const result = await enableDirectPush();
      if (result === 'enabled') {
        setNotificationRecovery(null);
        notifySuccess('System Notifications are on for this device.');
      } else if (result === 'denied') {
        setNotificationRecovery({ title: 'Notifications are blocked', message: 'Allow Notifications for Attendenz in your device or browser settings, then return here and try again.', action: 'settings' });
      } else if (result === 'not-configured') {
        setNotificationRecovery({ title: 'Reminders are unavailable', message: 'The reminder service is not configured for this app build. Attendance tracking remains available, but reminders cannot be enabled here.' });
      } else if (result === 'unavailable') {
        setNotificationRecovery({ title: 'Notifications are unavailable', message: 'Use the secure Attendenz app in a browser that supports Notifications and Service Workers.' });
      } else {
        setNotificationRecovery({ title: 'Notifications could not be enabled', message: 'The browser could not complete push registration. Check your connection and try again.', action: 'enable' });
      }
    } finally {
      setNotificationBusy(false);
      await refreshNotificationState();
    }
  };

  const updateSystemNotificationsEnabled = async (enabled: boolean) => {
    if (notificationBusy) return;
    if (!enabled) {
      setNotificationBusy(true);
      try {
        await disableDirectPush();
        setNotificationRecovery(null);
      } finally {
        setNotificationBusy(false);
        await refreshNotificationState();
      }
      return;
    }
    await enableSystemNotifications();
  };


  const rollbackUpdateState = async (): Promise<boolean> => {
    const keys = [
      'att_pwa_update_ready',
      'att_pwa_latest_version',
      'att_pwa_latest_build_revision',
      'att_pwa_update_summary',
      'att_pwa_release_type',
      'att_pwa_update_mode',
      'att_pwa_activation_pending_version',
      'att_pending_update_restore',
      'att_just_updated',
    ];
    const results = await Promise.allSettled(keys.map(key => storageRemoveItemChecked(key)));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length > 0) {
      failures.forEach(failure => console.error('Update rollback failed.', failure.reason));
      return false;
    }
    return true;
  };

  const handleApplyUpdate = async (withBackup: boolean) => {
    if (!navigator.onLine) {
      import('sonner').then(({ toast }) => toast.error("You're offline — connect to the internet once to update."));
      return;
    }

    if (withBackup) {
      setUpdatePhase('backing');
      const backupStarted = Date.now();
      const snapshotSaved = await createSnapshot('Pre-Update Backup');
      if (!snapshotSaved) {
        setUpdatePhase('none');
        import('sonner').then(({ toast }) => toast.error('Update stopped — the safety snapshot could not be created.'));
        return;
      }
      const snaps = getSnapshots();
      if (snaps.length > 0 && snaps[0].label.startsWith('Pre-Update Backup')) {
        try {
          await storageSetItemChecked('att_pending_update_restore', snaps[0].id);
        } catch (error) {
          console.error('Pending update marker persistence failed.', error);
          const rolledBack = await rollbackUpdateState();
          setUpdatePhase('none');
          import('sonner').then(({ toast }) => toast.error(rolledBack ? 'Update stopped — the pending restore marker could not be saved safely.' : 'Update stopped — cleanup also failed. Please retry.'));
          return;
        }
      }
      await new Promise(r => setTimeout(r, Math.max(0, 8000 - (Date.now() - backupStarted))));
      setProgressComplete(true);
      await new Promise(r => setTimeout(r, 350));
    }

    if (withBackup) {
      await new Promise(r => setTimeout(r, 5000));
    }

    setProgressComplete(false);
    setUpdatePhase('downloading');

    let applied = false;
    try {
      const applyPwa = (window as any).attendenzApplyPwaUpdate as ((onPhase: (phase: 'installing' | 'completed') => void) => Promise<boolean>) | undefined;
      applied = applyPwa ? (await applyPwa(phase => {
        if (phase === 'installing') {
          setProgressComplete(false);
          setUpdatePhase('installing');
        } else {
          setProgressComplete(true);
          setUpdatePhase('completed');
        }
      })) !== false : false;
    } catch (error) {
      console.error('Update activation failed.', error);
    }
    if (!applied) {
      const rolledBack = await rollbackUpdateState();
      setUpdatePhase('none');
      import('sonner').then(({ toast }) => toast.error(rolledBack ? 'Update could not be activated. Update markers were cleared; please retry.' : 'Update could not be activated, and cleanup failed. Please retry.'));
      return;
    }
    try {
      await storageCommitChecked(
        [['att_just_updated', 'true']],
        ['att_has_seen_welcome_v1', 'att_app_version'],
      );
      const cleanup = await Promise.allSettled([
        storageRemoveItemChecked('att_pwa_update_ready'),
        storageRemoveItemChecked('att_pwa_latest_version'),
        storageRemoveItemChecked('att_pwa_latest_build_revision'),
        storageRemoveItemChecked('att_pwa_update_summary'),
      ]);
      const cleanupFailures = cleanup.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (cleanupFailures.length > 0) throw cleanupFailures[0].reason;
    } catch (error) {
      console.error('Update state persistence failed.', error);
      const rolledBack = await rollbackUpdateState();
      setUpdatePhase('none');
      import('sonner').then(({ toast }) => toast.error(rolledBack ? 'Update state could not be saved. Update markers were cleared; please retry.' : 'Update state could not be saved, and cleanup failed. Please retry.'));
      return;
    }
    setProgressComplete(true);

    await new Promise(r => setTimeout(r, 1200));
    window.location.href = import.meta.env.BASE_URL || '/';
  };

  const [exportFormat, setExportFormat] = useState<'pdf' | 'excel' | 'csv'>('pdf');
  const [exportScope, setExportScope] = useState<'complete' | 'subject' | 'custom' | 'semester'>('complete');
  const [exportSelectedCategory, setExportSelectedCategory] = useState<string>('');
  const [exportStartDate, setExportStartDate] = useState<string>('');
  const [exportEndDate, setExportEndDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [exportSemester, setExportSemester] = useState<string>('Current Month');
  const [exportMsg, setExportMsg] = useState('');
  useEffect(() => {
    if (!exportMsg) return;
    const timer = window.setTimeout(() => setExportMsg(''), 10000);
    return () => window.clearTimeout(timer);
  }, [exportMsg]);
  const [runtimeStorageInfo, setRuntimeStorageInfo] = useState({ isIndexedDB: true, isPersistent: false, techTitle: 'Local Device Storage (IndexedDB + Cache)', usedMB: '0.00 MB', quotaMB: '0.00 GB' });
  useEffect(() => {
    async function detectStorage() {
      const hasIDB = typeof window !== 'undefined' && Boolean(window.indexedDB);
      let isPersisted = false; let usedStr = '0.00 MB'; let quotaStr = '0.00 GB';
      if (navigator.storage && navigator.storage.persisted) { try { isPersisted = await navigator.storage.persisted(); } catch (e) {} }
      if (navigator.storage && navigator.storage.estimate) {
        try {
          const est = await navigator.storage.estimate();
          if (est.usage !== undefined) usedStr = (est.usage / (1024 * 1024)).toFixed(2) + ' MB';
          if (est.quota !== undefined) quotaStr = (est.quota / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
        } catch (e) {}
      }
      let techTitle = 'Local Device Storage (IndexedDB + Cache)';
      if (hasIDB && isPersisted) techTitle = 'IndexedDB + Persistent Storage Granted';
      else if (hasIDB) techTitle = 'Local Device Storage (IndexedDB + Cache)';
      setRuntimeStorageInfo({ isIndexedDB: hasIDB, isPersistent: isPersisted, techTitle, usedMB: usedStr, quotaMB: quotaStr });
    }
    detectStorage();
  }, [isPersistentStorage]);

  const semesterRange = (period: string): { s: string; e: string } => {
    const now = new Date();
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (period === 'Current Month') return { s: iso(new Date(now.getFullYear(), now.getMonth(), 1)), e: iso(now) };
    if (period === 'Last 3 Months') return { s: iso(new Date(now.getFullYear(), now.getMonth() - 2, 1)), e: iso(now) };
    if (subjectMode === 'preloaded') {
      return { s: '2026-01-24', e: iso(now) };
    } else {
      let earliest = '';
      for (const key of Object.keys(homeSelections)) {
        const date = key.slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          if (!earliest || date < earliest) earliest = date;
        }
      }
      if (!earliest && customSubjects.length) {
        earliest = customSubjects.reduce((acc, s) => s.startDate && (!acc || s.startDate < acc) ? s.startDate : acc, '');
      }
      if (!earliest && customWards.length) {
        earliest = customWards.reduce((acc, w) => w.startDate && (!acc || w.startDate < acc) ? w.startDate : acc, '');
      }
      if (!earliest) earliest = iso(now);
      return { s: earliest, e: iso(now) };
    }
  };

  const aggregateRangeItems = (startStr: string, endStr: string) => {
    const start = startStr || '0000-01-01';
    const end = endStr || '9999-12-31';
    const entities: Array<{ name: string; category: string; isWard: boolean; plannedTotal: number; attendanceKey: string; isSGT?: boolean; sgtId?: string }> = [];
    const pushEntity = (name: string, category: string, isWard: boolean, planned: number, isSGT = false, sgtId?: string, entityId?: string) => {
      if (!entities.some(e => e.isWard === isWard && e.name.toLowerCase() === name.toLowerCase() && e.isSGT === isSGT)) {
        const id = entityId || getSubjectIdByName(name, isWard ? 'clinical' : 'academic');
        if (!id && !isSGT) {
          quarantineUnresolvedAttendance(isWard ? 'ward' : 'subject', name, null);
        }
        const attendanceKey = isSGT && sgtId
          ? getSGTKey(sgtId)
          : id
            ? (isWard ? getWardAttendanceKey(id) : getAcademicAttendanceKey(id))
            : '';
        entities.push({ name, category, isWard, plannedTotal: planned, attendanceKey, isSGT, sgtId });
      }
    };
    if (subjectMode === 'preloaded') {
      for (const cat of CATEGORIES) for (const s of cat.subjects) pushEntity(s.name, cat.name, false, getSubjectPlannedTotal(s.name));
      for (const s of INTEGRATED_SUBJECTS) pushEntity(s.name, 'Academic', false, getSubjectPlannedTotal(s.name));
      for (const ua of userAddedSubjects) {
        if (ua.subjectType === 'allied' && ua.parentName === 'Small Group Teaching') {
          pushEntity(ua.name, 'Clinical Wards', false, ua.plannedClasses || 0, true, ua.id, ua.id);
        } else {
          pushEntity(ua.name, 'Added by you', false, ua.plannedClasses || getSubjectPlannedTotal(ua.name), false, undefined, ua.id);
        }
      }
      for (const w of WARD_SUBJECTS) pushEntity(w.name, 'Clinical Wards', true, getPresetWardTotalPlanned(w.name));
      for (const e of presetWardSchedule) {
        if (!WARD_SUBJECTS.some(w => w.name.toLowerCase() === e.ward.toLowerCase())) {
          pushEntity(e.ward, 'Clinical Wards', true, getPresetWardTotalPlanned(e.ward));
        }
      }
    } else {
      for (const cs of customSubjects) {
        if (cs.subjectType === 'allied' && cs.parentName === 'Small Group Teaching') {
          pushEntity(cs.name, 'Clinical Wards', false, cs.plannedClasses || 0, true, cs.id, cs.id);
        } else {
          pushEntity(cs.name, cs.category || 'Custom Subject', false, cs.plannedClasses, false, undefined, cs.id);
        }
      }
      for (const cw of customWards) pushEntity(cw.name, 'Custom Wards', true, getCustomWardTotalPlanned(cw.startDate, cw.endDate), false, undefined, cw.id);
    }

    const agg = new Map<string, { name: string; category: string; attended: number; missed: number; plannedTotal: number; isSGT?: boolean; finished?: boolean }>();
    for (const [key, sel] of Object.entries(homeSelections)) {
      const date = key.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (date < start || date > end) continue;
      if (sel !== 'attended' && sel !== 'missed') continue;
      const rest = key.slice(11);
      for (const e of entities) {
        const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const normRest = norm(rest);
        if (!e.attendanceKey) continue;
        const aliases = [
          e.attendanceKey,
          e.isWard ? `ward-${e.name}` : e.name,
          e.name,
          e.isSGT && e.sgtId ? `sgt:${e.sgtId}` : '',
          e.isSGT && e.sgtId ? `sgt-${e.sgtId}` : '',
        ].filter(Boolean).map(norm);
        const matched = aliases.some(alias => normRest === alias || normRest.startsWith(alias + '_'));
        if (matched) {
          const id = `${e.isWard ? 'w' : 's'}_${e.name.toLowerCase()}${e.isSGT ? '_sgt' : ''}`;
          const cur = agg.get(id) || { name: e.name, category: e.category, attended: 0, missed: 0, plannedTotal: e.plannedTotal, isSGT: e.isSGT, finished: Boolean(finishedMap[e.attendanceKey]) };
          if (sel === 'attended') cur.attended += 1; else cur.missed += 1;
          agg.set(id, cur);
          break;
        }
      }
    }
    return Array.from(agg.values()).map(a => ({
      ...a,
      total: a.attended + a.missed,
      name: a.isSGT ? `${a.name} (SGT)` : a.name,
    }));
  };

  const confirmRoutineReset = async () => {
    if (!pendingRoutineReset) return;
    const action = pendingRoutineReset;
    let presetDataRestored = false;
    try {
      const snapshotLabel = action.startsWith('academic') ? 'Before Academic Restore' : 'Before Clinical Restore';
      if (!await createSnapshot(snapshotLabel)) {
        setPendingRoutineReset(null);
        import('sonner').then(({ toast }) => toast.error('Could not save a safety snapshot. Nothing was restored or cleared.'));
        return;
      }
      setSnapshots(getSnapshots());
      if (action === 'academic-routine') await resetPresetAcademicRoutine();
      else if (action === 'clinical-routine') await resetPresetWardPlacementDurations();
      else if (action.startsWith('academic')) {
        await restorePresetAcademicData();
        presetDataRestored = true;
        if (action === 'academic-data-attendance') await clearPresetAttendance('academic');
      } else {
        await restorePresetClinicalData();
        presetDataRestored = true;
        if (action === 'clinical-data-attendance') await clearPresetAttendance('clinical');
      }
      setPendingRoutineReset(null);
      const successMessage: Record<PresetRestoreAction, string> = {
        'academic-routine': 'Academic class days restored.',
        'clinical-routine': 'Clinical placement dates restored.',
        'academic-data': 'Academic defaults restored. Attendance was kept.',
        'clinical-data': 'Clinical defaults restored. Attendance was kept.',
        'academic-data-attendance': 'Academic defaults restored and attendance cleared for app-provided subjects.',
        'clinical-data-attendance': 'Clinical defaults restored and attendance cleared for app-provided placements.',
      };
      notifySuccess(successMessage[action]);
      void notifyRestoreChange(successMessage[action]);
    } catch (error) {
      console.error('Routine reset failed.', error);
      const failedWhileClearing = presetDataRestored && action.endsWith('-attendance');
      import('sonner').then(({ toast }) => toast.error(failedWhileClearing
        ? 'Default settings were restored, but attendance could not be cleared. Your attendance is unchanged.'
        : 'Could not restore the app defaults. Your attendance was not changed.'));
    }
  };

  const handleExecuteExport = async () => {
    setExportMsg('');
    const rawItems: Array<{ name: string; category?: string; attended: number; total: number; plannedTotal: number; sgtId?: string; isWard?: boolean; attendanceKey?: string; finished?: boolean }> = [];
    if (subjectMode === 'preloaded') {
      for (const cat of CATEGORIES) for (const sub of cat.subjects) {
        const id = getSubjectIdByName(sub.name, 'academic');
        if (!id) quarantineUnresolvedAttendance('subject', sub.name, null);
        const attendanceKey = id ? getAcademicAttendanceKey(id) : '';
        const data = attendanceKey ? subjects[attendanceKey] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
        rawItems.push({ name: sub.name, category: cat.name, attended: data.attended, total: data.attended + data.missed, plannedTotal: getSubjectPlannedTotal(sub.name) || 0, attendanceKey, finished: Boolean(finishedMap[attendanceKey]) });
      }
      for (const s of INTEGRATED_SUBJECTS) {
        const id = getSubjectIdByName(s.name, 'academic');
        if (!id) quarantineUnresolvedAttendance('subject', s.name, null);
        const attendanceKey = id ? getAcademicAttendanceKey(id) : '';
        const data = attendanceKey ? subjects[attendanceKey] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
        rawItems.push({ name: s.name, category: 'Academic', attended: data.attended, total: data.attended + data.missed, plannedTotal: getSubjectPlannedTotal(s.name) || 0, attendanceKey, finished: Boolean(finishedMap[attendanceKey]) });
      }
      for (const ua of userAddedSubjects) {
        if (ua.subjectType === 'allied' && ua.parentName === 'Small Group Teaching') {
          const sgtKey = getSGTKey(ua.id);
          const data = subjects[sgtKey] || { attended: 0, missed: 0 };
          rawItems.push({ name: `${ua.name} (SGT)`, category: 'Clinical Wards', attended: data.attended, total: data.attended + data.missed, plannedTotal: ua.plannedClasses ?? 0, sgtId: ua.id, attendanceKey: sgtKey, finished: Boolean(finishedMap[sgtKey]) });
        } else {
          const key = canonicalAttendanceKey('subject', ua.id || getSubjectIdByName(ua.name, 'academic'), ua.name);
          const data = key ? subjects[key] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
          rawItems.push({ name: ua.name, category: 'Added by you', attended: data.attended, total: data.attended + data.missed, plannedTotal: ua.plannedClasses ?? getSubjectPlannedTotal(ua.name) ?? 0, attendanceKey: key, finished: Boolean(finishedMap[key]) });
        }
      }
      const addedWards = new Set<string>();
      for (const w of WARD_SUBJECTS) {
        const key = canonicalAttendanceKey('ward', getSubjectIdByName(w.name, 'clinical'), w.name);
        const data = key ? wards[key] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
        rawItems.push({ name: `${w.name} (Ward)`, category: 'Clinical Wards', attended: data.attended, total: data.attended + data.missed, plannedTotal: getPresetWardTotalPlanned(w.name) || 0, isWard: true, attendanceKey: key, finished: Boolean(finishedMap[key]) });
        addedWards.add(w.name.toLowerCase());
      }
      for (const e of presetWardSchedule) {
        if (!addedWards.has(e.ward.toLowerCase())) {
          const key = canonicalAttendanceKey('ward', getSubjectIdByName(e.ward, 'clinical'), e.ward);
          const data = key ? wards[key] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
          rawItems.push({ name: `${e.ward} (Ward)`, category: 'Clinical Wards', attended: data.attended, total: data.attended + data.missed, plannedTotal: getPresetWardTotalPlanned(e.ward) || 0, isWard: true, attendanceKey: key, finished: Boolean(finishedMap[key]) });
          addedWards.add(e.ward.toLowerCase());
        }
      }
    } else {
      for (const cs of customSubjects) {
        if (cs.subjectType === 'allied' && cs.parentName === 'Small Group Teaching') {
          const sgtKey = getSGTKey(cs.id);
          const data = subjects[sgtKey] || { attended: 0, missed: 0 };
          rawItems.push({ name: `${cs.name} (SGT)`, category: 'Clinical Wards', attended: data.attended, total: data.attended + data.missed, plannedTotal: cs.plannedClasses ?? 0, sgtId: cs.id, attendanceKey: sgtKey, finished: Boolean(finishedMap[sgtKey]) });
        } else {
          const key = canonicalAttendanceKey('subject', cs.id || getSubjectIdByName(cs.name, 'academic'), cs.name);
          const data = key ? subjects[key] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
          rawItems.push({ name: cs.name, category: cs.category || 'Custom Subject', attended: data.attended, total: data.attended + data.missed, plannedTotal: cs.plannedClasses ?? 0, attendanceKey: key, finished: Boolean(finishedMap[key]) });
        }
      }
      for (const cw of customWards) {
        const key = canonicalAttendanceKey('ward', cw.id || getSubjectIdByName(cw.name, 'clinical'), cw.name);
        const data = key ? wards[key] || { attended: 0, missed: 0 } : { attended: 0, missed: 0 };
        rawItems.push({ name: `${cw.name} (Ward)`, category: 'Custom Wards', attended: data.attended, total: data.attended + data.missed, plannedTotal: getCustomWardTotalPlanned(cw.startDate, cw.endDate, cw.vacationPeriods) ?? 0, isWard: true, attendanceKey: key, finished: Boolean(finishedMap[key]) });
      }
    }

    let filteredItems = rawItems;
    let filterTitle = 'Complete Attendance';
    if (exportScope === 'subject') {
      if (!exportSelectedCategory) {
        setExportMsg('Please choose an attendance category first.');
        return;
      }
      if (exportSelectedCategory === 'academic') {
        filteredItems = rawItems.filter(item => !item.isWard && !item.sgtId);
        filterTitle = 'Academic Attendance';
      } else if (exportSelectedCategory === 'clinical') {
        filteredItems = rawItems.filter(item => Boolean(item.isWard || item.sgtId));
        filterTitle = 'Clinical Attendance';
      } else if (exportSelectedCategory === 'block') {
        filteredItems = [];
        filterTitle = 'Block Posting Attendance';
      } else {
        setExportMsg('Please choose a valid attendance category.');
        return;
      }
    } else if (exportScope === 'custom') {
      if (!exportStartDate) {
        setExportMsg('Please select a start date.');
        return;
      }
      if (exportStartDate > exportEndDate) {
        setExportMsg('Start date must be before or equal to end date.');
        return;
      }
      filteredItems = aggregateRangeItems(exportStartDate, exportEndDate);
      const fmtNice = (iso: string) => { const d = new Date(iso + 'T12:00:00'); const day = d.getDate(); const suf = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'; return `${day}${suf} ${d.toLocaleString('en-US', { month: 'short' })} '${String(d.getFullYear()).slice(2)}`; };
      filterTitle = `${fmtNice(exportStartDate)} – ${fmtNice(exportEndDate)}`;
    } else if (exportScope === 'semester') {
      const r = semesterRange(exportSemester);
      filteredItems = aggregateRangeItems(r.s, r.e);
      filterTitle = `Semester – ${exportSemester}`;
    }

    const reportItems = filteredItems.map(item => {
      const total = item.total; const attended = item.attended; const plannedTotal = item.plannedTotal;
      const pct = total > 0 ? (attended / total) * 100 : 0;
      const target = preferredPercentage || 75;
      let neededText = '0 needed';
      if (pct < target) {
        if (target < 100) {
          const needed = Math.ceil((target * total - 100 * attended) / (100 - target));
          neededText = `${needed > 0 ? needed : 0} needed`;
        } else {
          neededText = `${total - attended} more attendances needed`;
        }
      } else if (total > 0) neededText = 'Target Achieved';
      return { name: item.name, category: item.category, attended, total, plannedTotal, pct, neededForTarget: neededText, isFinished: Boolean(item.finished), attendanceKey: item.attendanceKey };
    });
    const semesterDates = exportScope === 'semester' ? semesterRange(exportSemester) : null;
    const blockDateRange: { start: string; end: string } | null = exportScope === 'custom'
      ? { start: exportStartDate, end: exportEndDate }
      : semesterDates ? { start: semesterDates.s, end: semesterDates.e } : null;
    const blockStats = new Map<string, { attended: number; missed: number; planned: number }>();
    if (exportScope !== 'subject' || exportSelectedCategory === 'block') blockPosting.config.placements.forEach(placement => {
      const sessions = getBlockPlannedSessions(placement, subjectMode).filter(session => !blockDateRange || (session.date >= blockDateRange.start && session.date <= blockDateRange.end));
      const stats = blockStats.get(placement.departmentId) || { attended: 0, missed: 0, planned: 0 };
      sessions.forEach(session => {
        const mark = blockPosting.attendance[blockAttendanceKey(placement.id, session.date, session.kind)];
        if (mark?.status === 'off') return;
        stats.planned += 1;
        if (mark?.status === 'attended') stats.attended += 1;
        else if (mark?.status === 'missed') stats.missed += 1;
      });
      blockStats.set(placement.departmentId, stats);
    });
    const blockReportItems = Array.from(blockStats.entries()).filter(([, stats]) => stats.planned > 0 || stats.attended + stats.missed > 0).map(([departmentId, stats]) => {
        const departmentName = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === departmentId)?.name || 'Department';
        const total = stats.attended + stats.missed;
        const target = preferredPercentage || 75;
        const pct = total > 0 ? (stats.attended / total) * 100 : 0;
        const needed = target < 100 ? Math.max(0, Math.ceil((target * total - 100 * stats.attended) / (100 - target))) : Math.max(0, total - stats.attended);
        return {
          name: departmentName,
          category: 'Block Posting',
          attended: stats.attended,
          total,
          plannedTotal: stats.planned,
          pct,
          neededForTarget: total > 0 && pct >= target ? 'Target Achieved' : `${needed} needed`,
        };
      });
    const overallAttended = [...reportItems, ...blockReportItems].reduce((sum, item) => sum + item.attended, 0);
    const overallTotal = [...reportItems, ...blockReportItems].reduce((sum, item) => sum + item.total, 0);
    const overallPct = overallTotal > 0 ? (overallAttended / overallTotal) * 100 : 0;
    if (filteredItems.length === 0 && blockReportItems.length === 0) {
      setExportMsg(exportScope === 'custom' ? 'No attendance records inside the selected date range — nothing to export yet.' : 'No attendance records inside the selected period — nothing to export yet.');
      return;
    }
    const reportOptions = {
      studentName: username || 'Medical Student',
      profileImage: profileImage || getDefaultAvatar(),
      routineMode: subjectMode === 'preloaded' ? 'MBBS 5th Year Curriculum' : 'Custom Routine Mode',
      targetPct: preferredPercentage || 75,
      filterTitle,
      items: reportItems,
      blockItems: blockReportItems,
      overallAttended,
      overallTotal,
      overallPct
    };
    setBusy('Exporting…');
    try {
      if (exportFormat === 'pdf') await generatePDFReport(reportOptions);
      else if (exportFormat === 'excel') await generateExcelReport(reportOptions);
      else if (exportFormat === 'csv') generateCSVReport(reportOptions);
      notifySuccess('Report exported.');
    } catch (error) {
      console.error('Attendance report export failed', error);
      setExportMsg('Export failed. Please try again.');
    } finally { setBusy(null); }
  };

  const [activeSettingModal, setActiveSettingModal] = useState<'preferredPc' | 'curriculum' | 'snapshot' | 'export' | 'dataProtection' | 'identity' | 'feedback' | 'notifications' | 'theme' | 'font' | 'navBarStyle' | null>(null);
  const closeSettingsModal = () => { setActiveSettingModal(null); setPendingPct(null); setShowDeleteDataDialog(false); setSnapshotMsg(''); setExportMsg(''); };
  const [transferImportData, setTransferImportData] = useState<any>(null);
  const transferFileInputRef = useRef<HTMLInputElement>(null);

  const handleShareData = async () => {
    const success = await shareDataAsJSON();
    if (success === true) { void notifyDataTransfer('Your app data transfer file is ready.'); notifySuccess('Transfer file ready!'); }
    else if (success !== 'cancelled') import('sonner').then(({ toast }) => toast.error('Failed to prepare transfer file.'));
  };
  const handleTransferFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      import('sonner').then(({ toast }) => toast.error('Transfer file is too large. Please choose a file under 5 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        assertBackupSize(content);
        setTransferImportData(validateBackupPayload(JSON.parse(content)));
      } catch (err) { import('sonner').then(({ toast }) => toast.error(err instanceof Error ? err.message : 'Invalid transfer file format.')); }
    };
    reader.readAsText(file);
  };
  const executeTransferImport = async () => {
    if (!transferImportData || operationBusy) return;
    setBusy('restore');
    if (!await createSnapshot('Pre-Transfer Restore')) {
      import('sonner').then(({ toast }) => toast.error('Transfer stopped — the safety snapshot could not be created.'));
      setBusy(null);
      return;
    }

    try {
      await flushStorageWrites();
      const entries = Object.entries(transferImportData).map(([key, value]) => [
        key,
        typeof value === 'string' ? value : JSON.stringify(value),
      ] as [string, string]);
      await storageCommitChecked(entries);

      const migrationFlags = [
        'att_mode_separation_done_v1',
        'att_attendance_key_migration_v5_done_preloaded',
        'att_attendance_key_migration_v5_done_custom',
      ];
      await Promise.all(migrationFlags.map(flag => storageRemoveItemChecked(flag)));

      notifySuccess('Data transferred successfully! Reloading...');
      setLocation('/');
      setTimeout(() => window.location.reload(), 1500);
    } catch {
      import('sonner').then(({ toast }) => toast.error('Transfer failed. Your safety snapshot is still available; no success was reported.'));
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => { autoSnapshotOnLoad(); setSnapshots(getSnapshots()); }, []);
  const handleTakeSnapshot = async () => {
    const success = await createSnapshot('Manual Checkpoint');
    if (!success) {
      setSnapshotMsg('✗ Snapshot could not be saved.');
      setTimeout(() => setSnapshotMsg(''), 10000);
      return;
    }
    triggerConfirmationFeedback('success');
    setSnapshots(getSnapshots());
    setSnapshotMsg('✓ Snapshot created successfully!');
    setTimeout(() => setSnapshotMsg(''), 10000);
  };
  const handleRestoreSnapshot = async (id: string) => {
    if (operationBusy) return;
    setBusy('restore');
    if (await restoreSnapshot(id)) {
      triggerConfirmationFeedback('success');
      setSnapshotMsg('✓ Snapshot restored! Refreshing page...');
      setLocation('/');
      setTimeout(() => window.location.reload(), 1500);
    } else {
      setSnapshotMsg('✗ Failed to restore snapshot.');
      setTimeout(() => setSnapshotMsg(''), 10000);
    }
    setBusy(null);
  };
  const handleDeleteSnapshot = async () => {
    if (!snapshotToDelete) return;
    const remaining = getSnapshots().filter(s => s.id !== snapshotToDelete.id);
    const json = JSON.stringify(remaining);
    try {
      await storageSetItemChecked(SNAPSHOTS_KEY, json);
      setSnapshots(remaining);
      triggerConfirmationFeedback('danger');
      setSnapshotToDelete(null);
      setSnapshotMsg('✓ Snapshot deleted.');
      setTimeout(() => setSnapshotMsg(''), 10000);
    } catch {
      setSnapshotMsg('✗ Snapshot could not be deleted.');
      setTimeout(() => setSnapshotMsg(''), 10000);
    }
  };
  const handleClearCache = () => {
    const cleared = clearLocalCache();
    triggerConfirmationFeedback('success');
    setSnapshotMsg(`✓ Cleared ${cleared} temporary cached items safely! Attendance records & subjects remain 100% intact.`);
    setTimeout(() => setSnapshotMsg(''), 10000);
  };
  const handleDeleteAllData = async () => {
    if (operationBusy) return;
    setBusy('Deleting app data…');
    try {
      await storageSetItemChecked(PENDING_DELETE_ALL_KEY, 'true');
      try {
        if (!await deleteRemoteDevice()) console.error('Remote device deletion did not complete before local wipe.');
      } catch (error) { console.error('Remote device deletion failed before local wipe.', error); }
      try {
        if (!await disableDirectPush()) console.error('Direct push unsubscription did not complete before local wipe.');
      } catch (error) { console.error('Direct push unsubscription failed before local wipe.', error); }
      setShowDeleteDataDialog(false);
      triggerConfirmationFeedback('danger');
      notifySuccess('All app data deleted. Returning to Welcome and Setup…');
      window.setTimeout(() => window.location.reload(), 700);
    } catch (error) {
      import('sonner').then(({ toast }) => toast.error(error instanceof Error ? error.message : 'Could not delete all app data. Nothing was cleared.'));
    } finally {
      setBusy(null);
    }
  };

  const [themePreference, setThemePreference] = useState<ThemePreference>(() => readThemePreference());
  const [accentTheme, setAccentTheme] = useState<AccentTheme>(() => readAccentTheme());
  const [fontPreference, setFontPreference] = useState<FontPreference>(() => readFontPreference());
  const [navBarStyle, setNavBarStyleState] = useState<NavBarStyle>(() => readNavBarStyle());
  const [vibrationEnabled, setVibrationEnabledState] = useState(() => getVibrationEnabled());
  const [vibrationStyle, setVibrationStyleState] = useState<VibrationStyle>(() => getVibrationStyle());
  const [soundEnabled, setSoundEnabledState] = useState(() => getSoundEnabled());
  const [soundStyle, setSoundStyleState] = useState<SoundStyle>(() => getSoundStyle());
  const [soundVolume, setSoundVolumeState] = useState(() => getSoundVolume());
  const vibrationSupported = isVibrationSupported();
  const [showVibrationInfo, setShowVibrationInfo] = useState(false);
  const updateVibrationEnabled = (enabled: boolean) => { if (!vibrationSupported) return; setVibrationEnabledState(enabled); setVibrationEnabled(enabled); };
  const updateVibrationStyle = (style: VibrationStyle) => { setVibrationStyleState(style); setVibrationStyle(style); };
  const updateSoundEnabled = (enabled: boolean) => { setSoundEnabledState(enabled); setSoundEnabled(enabled); };
  const updateSoundStyle = (style: SoundStyle) => { setSoundStyleState(style); setSoundStyle(style); };
  const updateSoundVolume = (volume: number) => { setSoundVolumeState(volume); setSoundVolume(volume); };

  const detectGender = (name: string): 'male' | 'female' | 'neutral' => {
    if (!name || name.length < 2) return 'neutral';
    const n = name.toLowerCase();
    const femaleNames = ['mary', 'jane', 'sarah', 'fatima', 'aisha', 'zainab', 'ananya', 'ishani', 'diya', 'sana', 'nora', 'luna'];
    const femaleEndings = ['a', 'i', 'ee', 'ya', 'an'];
    if (femaleNames.some(fn => n.includes(fn))) return 'female';
    if (femaleEndings.some(fe => n.endsWith(fe))) return 'female';
    return 'male';
  };
  const getDefaultAvatar = () => {
    const gender = detectGender(username);
    if (gender === 'female') return femaleStudentProfile;
    if (gender === 'male') return maleStudentProfile;
    return neutralStudentProfile;
  };
  const handleImageClick = () => { fileInputRef.current?.click(); };
  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_SIZE = 400;
          let width = img.width; let height = img.height;
          if (width > height) { if (width > MAX_SIZE) { height *= MAX_SIZE / width; width = MAX_SIZE; } }
          else { if (height > MAX_SIZE) { width *= MAX_SIZE / height; height = MAX_SIZE; } }
          canvas.width = width; canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) { ctx.drawImage(img, 0, 0, width, height); updateProfileImage(canvas.toDataURL('image/jpeg', 0.85)); }
        };
        img.src = event.target?.result as string;
      };
      reader.readAsDataURL(file);
    }
  };

  const [backupTransferOpen, setBackupTransferOpen] = useState(false);
  useEffect(() => {
    const modalOpen = Boolean(isEditingName || showDeleteDataDialog || showUpdatePrompt || pendingPct !== null || snapshotToRestore || snapshotToDelete || activeSettingModal || backupTransferOpen || restoreConfirmType || logbookModeMessage !== null);
    if (!modalOpen) return;
    lockScroll();
    return () => unlockScroll();
  }, [isEditingName, showDeleteDataDialog, showUpdatePrompt, pendingPct, snapshotToRestore, snapshotToDelete, activeSettingModal, backupTransferOpen, restoreConfirmType, logbookModeMessage]);

  return (
    <Layout>
      <div className="max-w-xl mx-auto space-y-2 pb-6 scroll-reachability">
        <section className="settings-profile-hero">
          <div className="settings-profile-kicker"><span>STUDENT ACCOUNT</span></div>
          <button type="button" onClick={() => setActiveSettingModal('identity')} className="settings-profile-action">
            <span className="settings-profile-avatar"><img src={profileImage || getDefaultAvatar()} alt="Profile" className="h-full w-full object-cover" /></span>
            <span className="settings-profile-copy"><small>ACTIVE CURRICULUM</small><strong>{username}</strong></span>
          </button>
          <div className="settings-profile-metrics"><span><small>CURRICULUM</small><strong>{getActiveCurriculumName()}</strong></span><span><small>ATTENDANCE TARGET</small><strong>{preferredPercentage}%</strong></span></div>
        </section>
        <div className="settings-shortcuts">
          <button type="button" onClick={() => setActiveSettingModal('preferredPc')}><span className="settings-shortcut-icon">%</span><span><small>ATTENDANCE</small><strong>Target</strong></span></button>
          <button type="button" onClick={() => setActiveSettingModal('notifications')}><span className="settings-shortcut-icon"><Bell className="h-4 w-4" /></span><span><small>ALERTS</small><strong>Notifications</strong></span></button>
          <button type="button" onClick={() => setActiveSettingModal('export')}><span className="settings-shortcut-icon"><Upload className="h-4 w-4" /></span><span><small>DATA</small><strong>Export Data</strong></span></button>
        </div>

        {/* 2. App Settings */}
        <div className="contents">
          <StickySectionLabel label="App Settings" stackIndex={1} zClass="z-30" />
          <div className="bg-card/80 backdrop-blur-xl border border-border/70 rounded-2xl shadow-sm overflow-hidden">
            <div className="divide-y divide-border/40">
              <div className="flex items-center gap-3 p-3.5 sm:p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary"><ClipboardCheck className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1"><span className="block text-xs font-semibold text-foreground">Block Posting Logbook</span><span className="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">Track Block Posting and optional Roster Duty attendance.</span></span>
                <SettingToggle checked={blockPosting.config.logbookEnabled} onChange={enabled => { blockPosting.updateConfig(current => ({ ...current, logbookEnabled: enabled })); setLogbookModeMessage(enabled); }} label="Block Posting Logbook" disabled={!blockPosting.hydrated} />
              </div>
              <SettingRow icon={<Vibrate className="w-4 h-4" />} title="Feedback & Sounds" description="Choose how Attendenz responds after you save or mark attendance" tone="violet" onClick={() => setActiveSettingModal('feedback')} />
              <SettingRow icon={<Type className="w-4 h-4" />} title="Fonts" description="Choose and apply a readable app font" tone="violet" onClick={() => setActiveSettingModal('font')} />
              <SettingRow icon={<Palette className="w-4 h-4" />} title="Theme & Appearance" description="Choose light/dark mode and an accent color" tone="primary" onClick={() => setActiveSettingModal('theme')} />
              <SettingRow icon={<PanelBottom className="w-4 h-4" />} title="Nav Bar Style" description="Choose a fixed or floating navigation bar" tone="primary" onClick={() => setActiveSettingModal('navBarStyle')} />
            </div>
          </div>
        </div>
        {/* 3. Storage & Data */}
        <div className="contents">
          <StickySectionLabel label="Storage & Data" stackIndex={2} zClass="z-30" />
          <div className="bg-card/80 backdrop-blur-xl border border-border/70 rounded-2xl shadow-sm overflow-hidden divide-y divide-border/40">
            <SettingRow icon={<Database className="w-4 h-4" />} title="BackUp or Restore" description="Back up, restore, or transfer your complete app data." tone="blue" onClick={() => setBackupTransferOpen(true)} />
            <SettingRow icon={<SnapshotIcon className="w-4 h-4" />} title="Snapshots & Storage" description="Manage local state backups & cache" tone="primary" onClick={() => setActiveSettingModal('snapshot')} />
            <SettingRow icon={<Database className="w-4 h-4" />} title="Data Protection & Storage" description={runtimeStorageInfo.techTitle} tone="emerald" onClick={() => setActiveSettingModal('dataProtection')} />
            <SettingRow icon={<RefreshCw className="w-4 h-4" />} title="Restore Academic & Clinical" description="Restore Attendenz app defaults; optionally clear attendance." tone="amber" onClick={() => setShowRoutineResetMenu(true)} />
          </div>
        </div>
        {/* 4. App Info */}
        <div className="contents">
          <StickySectionLabel label="App Info" stackIndex={3} zClass="z-30" />
          <div className="bg-card/80 backdrop-blur-xl border border-border/70 rounded-2xl shadow-sm overflow-hidden">
            <div className="p-4 sm:p-5 space-y-4 bg-gradient-to-br from-primary/5 via-card to-card">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl overflow-hidden shrink-0 border border-primary/30 bg-primary/10 shadow-sm"><img src={`${import.meta.env.BASE_URL || '/'}Logo.jpeg`} alt="Attendenz Logo" className="w-full h-full object-cover" /></div>
                <div className="min-w-0 flex-1 text-left"><div className="flex items-center justify-between gap-2"><p className="font-extrabold text-sm text-foreground truncate">Attendenz Tracker</p>{isUpdateAvailable ? <span className="text-[9px] font-extrabold text-amber-500 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">Update Available</span> : <span className="text-[9px] font-extrabold text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">Up to Date</span>}</div><p className="text-xs font-semibold text-muted-foreground mt-1">Version {installedVersion}</p><p className="text-[11px] text-muted-foreground/90 mt-0.5">Developer: <strong className="text-foreground">benzavraar</strong></p><p className="text-[11px] text-muted-foreground/90">Storage Used: {runtimeStorageInfo.usedMB}</p></div>
              </div>
              <div className="flex gap-2 pt-1"><button type="button" onClick={() => setWhatsNewOpen(true)} className="action-button action-button--neutral flex-1"><Sparkles className="w-4 h-4 text-primary" />What’s New</button>{isUpdateAvailable && <button type="button" onClick={() => setShowUpdatePrompt(true)} className="action-button action-button--update flex-1"><RefreshCw className="w-4 h-4" />Update App</button>}</div>
            </div>
          </div>
        </div>

          <ModalSheet open={showRoutineResetMenu} onClose={() => setShowRoutineResetMenu(false)} ariaLabel="Restore Academic and Clinical" maxWidth="max-w-sm" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">Restore Academic & Clinical</h3><p className="mt-1 text-[10px] text-muted-foreground">Only app-provided subjects are affected.</p></div>} bodyClassName="space-y-2 p-4 text-left max-h-[70dvh] overflow-y-auto">
            {subjectMode !== 'preloaded' && <p className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-[10px] leading-relaxed text-muted-foreground">You’re using a custom routine. Its subjects and attendance won’t be changed, and there are no app-provided subjects to restore.</p>}
            {PRESET_RESTORE_OPTIONS.map(option => (
              <button key={option.id} type="button" disabled={subjectMode !== 'preloaded'} onClick={() => { setPendingRoutineReset(option.id); setShowRoutineResetMenu(false); }} className="w-full rounded-xl border border-border bg-card p-3 text-left text-xs font-extrabold text-foreground disabled:opacity-40">
                {option.title}<span className="mt-1 block text-[10px] font-medium leading-relaxed text-muted-foreground">{option.description}</span>
              </button>
            ))}
          </ModalSheet>
          <ModalSheet open={pendingRoutineReset !== null} onClose={() => setPendingRoutineReset(null)} ariaLabel={pendingRoutineReset ? PRESET_RESTORE_CONFIRMATIONS[pendingRoutineReset].title : 'Confirm restore'} maxWidth="max-w-sm" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">{pendingRoutineReset ? PRESET_RESTORE_CONFIRMATIONS[pendingRoutineReset].title : 'Confirm restore'}</h3></div>} bodyClassName="space-y-3 p-4 text-left">
            {pendingRoutineReset && <p className="text-xs leading-relaxed text-muted-foreground">{PRESET_RESTORE_CONFIRMATIONS[pendingRoutineReset].message}</p>}
            <div className="flex gap-2"><button type="button" onClick={() => setPendingRoutineReset(null)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={() => void confirmRoutineReset()} className="action-button action-button--warning flex-1 text-[10px] leading-tight">{pendingRoutineReset ? PRESET_RESTORE_CONFIRMATIONS[pendingRoutineReset].button : 'Confirm'}</button></div>
          </ModalSheet>

          <ModalSheet open={logbookModeMessage !== null} onClose={() => setLogbookModeMessage(null)} ariaLabel="Block Posting Logbook setting updated" maxWidth="max-w-sm" header={<div className="text-center"><span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary"><ClipboardCheck className="h-5 w-5" /></span><h3 className="text-sm font-bold text-foreground">Block Posting Logbook {logbookModeMessage ? 'On' : 'Off'}</h3></div>} bodyClassName="space-y-4 p-5 text-center">
            <p className="text-xs leading-relaxed text-muted-foreground">{logbookModeMessage ? 'On — Show and mark Block Logbook. Academic and Clinical attendance stays visible for reference.' : 'Off — Logbook is hidden from Home. Academic and Clinical attendance works normally.'}</p>
            <button type="button" onClick={() => setLogbookModeMessage(null)} className="action-button action-button--neutral w-full">Got it</button>
          </ModalSheet>

          <ModalSheet open={backupTransferOpen} onClose={() => setBackupTransferOpen(false)} ariaLabel="Export/Transfer" maxWidth="max-w-lg" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">Export/Transfer</h3><p className="mt-1 text-[10px] text-muted-foreground">Complete app backup keeps both Preset and Custom workspaces.</p></div>} bodyClassName="p-6 space-y-4 text-left">

                  {busy && <p className="text-xs font-semibold text-center text-primary bg-primary/10 py-2 rounded-xl">{busy}</p>}

                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-2 flex items-center gap-1.5">
                      <Send className="w-3.5 h-3.5" /> Export/Transfer
                    </p>
                    <div className="space-y-2">
                      <button
                        onClick={handleShareData}
                        className="action-button action-button--transfer w-full"
                      >
                        <Send className="w-4 h-4" /> Send to Another Device
                      </button>
                      <button
                          onClick={async () => {
                            setBusy('Backing up…');
                            const exported = await exportDataAsJSON();
                            setBusy(null);
                            if (exported === true) {
                              void notifyDataTransfer('Your app data backup was downloaded.');
                              notifySuccess('Backup downloaded.');
                            } else {
                              import('sonner').then(({ toast }) => toast.error('Backup failed. No download was completed.'));
                            }
                          }}
                        className="action-button action-button--save w-full"
                      >
                        <Upload className="w-4 h-4" /> Export Backup (.json)
                      </button>
                    </div>
                  </div>

                  <div className="border-t border-border/40 pt-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground mb-2 flex items-center gap-1.5">
                      <RefreshCw className="w-3.5 h-3.5" /> Restore Data
                    </p>
                    <div className="space-y-2">
                      <button
                        onClick={() => setRestoreConfirmType('transfer')}
                        className="action-button action-button--transfer w-full"
                      >
                        <Download className="w-4 h-4" /> Receive from Another Device
                      </button>
                      <button
                        onClick={() => setRestoreConfirmType('file')}
                        className="action-button action-button--transfer w-full"
                      >
                        <RefreshCw className="w-4 h-4" /> Restore from File
                      </button>
                      <input
                        type="file"
                        ref={transferFileInputRef}
                        onChange={handleTransferFileSelect}
                        accept=".json"
                        className="hidden"
                      />
                      <input
                        type="file"
                        ref={backupFileInputRef}
                        accept=".json"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            importDataFromJSON(file, (success) => {
                              if (success) {
                                triggerConfirmationFeedback('success');
                                void notifyDataTransfer('Your app data backup was restored successfully.');
                                import('sonner').then(({ toast }) => toast.info('Backup restored successfully! Reloading app...'));
                                setLocation('/');
                                window.location.reload();
                              } else {
                                import('sonner').then(({ toast }) => toast.info('Failed to restore backup. Please ensure the file is valid.'));
                              }
                            });
                          }
                          e.target.value = '';
                        }}
                      />
                    </div>

                    {restoreConfirmType && (
                      <div className="mt-3 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                        <div className="flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                          <p className="text-xs text-amber-500 font-semibold">
                            Restoring will replace all current data with the backup data. Any attendance marked after the backup was created will be lost.
                            A safety snapshot of your current data will be created automatically.
                          </p>
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => setRestoreConfirmType(null)}
                            className="action-button action-button--cancel flex-1"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={() => {
                              if (restoreConfirmType === 'file') {
                                backupFileInputRef.current?.click();
                              } else if (restoreConfirmType === 'transfer') {
                                transferFileInputRef.current?.click();
                              }
                              setRestoreConfirmType(null);
                            }}
                            className="action-button action-button--warning flex-1"
                          >
                            Continue Restore
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {transferImportData && (
                    <div className="bg-muted/30 p-3.5 rounded-2xl border border-border/50 text-left space-y-3">
                      <div className="flex items-center gap-2 text-amber-500 mb-1">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <p className="text-xs font-bold">Import Data Confirmation</p>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">The selected backup will be merged with the data already on this device, including both Preset and Custom workspaces. Existing data is not removed. We recommend creating a Full App Backup before continuing.</p>
                      <div className="bg-background rounded-xl border border-border/60 p-2.5 space-y-1.5 mt-2">
                        <div className="flex justify-between text-xs"><span className="text-muted-foreground">App Version</span><span className="font-bold text-foreground">{transferImportData.att_app_version || 'Unknown'}</span></div>
                        <div className="flex justify-between text-xs"><span className="text-muted-foreground">Routine Mode</span><span className="font-bold text-foreground">{transferImportData.att_subject_mode === 'preloaded' ? 'MBBS 5th Year' : 'Custom Routine'}</span></div>
                        <div className="flex justify-between text-xs"><span className="text-muted-foreground">Total Snapshots</span><span className="font-bold text-foreground">{transferImportData.attendenz_snapshots_v1 ? JSON.parse(transferImportData.attendenz_snapshots_v1).length : 0}</span></div>
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-2">
                        <button onClick={() => setTransferImportData(null)} className="action-button action-button--cancel w-full">Cancel</button>
                        <button onClick={executeTransferImport} className="action-button action-button--danger w-full">Merge & Import</button>
                      </div>
                    </div>
                  )}
        </ModalSheet>

          <ModalSheet open={Boolean(activeSettingModal)} onClose={closeSettingsModal} ariaLabel="Settings dialog" labelledBy="settings-modal-title" maxWidth="max-w-2xl"
            header={<div className="text-center"><h3 id="settings-modal-title" className="break-words text-sm font-bold text-foreground sm:text-base">{activeSettingModal === 'preferredPc' && 'Curriculum Percentage'}{activeSettingModal === 'snapshot' && 'Snapshots & Storage'}{activeSettingModal === 'export' && 'Export Attendance Data'}{activeSettingModal === 'dataProtection' && 'Data Protection & Storage'}{activeSettingModal === 'identity' && 'Identity Card'}{activeSettingModal === 'feedback' && 'Feedback & Sounds'}{activeSettingModal === 'notifications' && 'System Notifications'}{activeSettingModal === 'theme' && 'Theme & Appearance'}{activeSettingModal === 'font' && 'Fonts'}{activeSettingModal === 'navBarStyle' && 'Nav Bar Style'}</h3><p className="mt-1 text-[10px] leading-relaxed text-muted-foreground sm:text-xs">{activeSettingModal === 'preferredPc' && 'Target attendance threshold percentage'}{activeSettingModal === 'snapshot' && 'Manage local state backups and cache'}{activeSettingModal === 'export' && 'Export records in PDF, Excel, or CSV formats'}{activeSettingModal === 'dataProtection' && runtimeStorageInfo.techTitle}{activeSettingModal === 'identity' && 'Profile, display name, and active curriculum'}{activeSettingModal === 'feedback' && 'Choose what you hear after a confirmation'}{activeSettingModal === 'notifications' && 'Choose reminders, routine updates, and app alerts'}{activeSettingModal === 'theme' && 'Choose the interface theme and accent appearance'}{activeSettingModal === 'font' && 'Choose a readable font for the app'}{activeSettingModal === 'navBarStyle' && 'Choose how the primary navigation sits and responds to scrolling'}</p></div>}
            bodyClassName="p-4 sm:p-6 space-y-4 text-left"
            footer={activeSettingModal === 'preferredPc' && pendingPct === null ? <button type="button" onClick={closeSettingsModal} className="action-button action-button--save">Save &amp; Close</button> : undefined}>
                  <div className="pt-1 flex-1 min-h-0 overflow-y-auto">
                    {activeSettingModal === 'identity' && (
                      <div className="space-y-4">
                        <div className="flex items-center gap-4 rounded-2xl border border-border/50 bg-muted/20 p-4">
                          <button type="button" onClick={handleImageClick} className="relative w-20 h-20 rounded-2xl overflow-hidden shrink-0 border border-primary/30 bg-primary/10 focus:outline-none focus:ring-2 focus:ring-primary/40" aria-label="Change profile picture">
                            <AnimatePresence mode="wait"><motion.img key={profileImage || 'default'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} src={profileImage || getDefaultAvatar()} className="w-full h-full object-cover" alt="Profile" /></AnimatePresence>
                            <span className="absolute inset-x-0 bottom-0 bg-black/50 py-1 text-[9px] font-bold text-white">Change</span>
                          </button>
                          <input type="file" ref={fileInputRef} onChange={handleImageChange} className="hidden" accept="image/png, image/jpeg, image/jpg, image/webp, image/*" />
                          <div className="min-w-0 flex-1 text-left">
                            <p className="text-lg font-extrabold text-foreground truncate">{username}</p>
                            <p className="text-[11px] text-muted-foreground mt-1">Active: {getActiveCurriculumName()}</p>
                            <button type="button" onClick={() => { setNameInput(username); setIsEditingName(true); }} className="action-button action-button--edit action-button--compact mt-3">Edit Name</button>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">Your profile picture and display name are stored locally with the rest of your app data.</p>
                      </div>
                    )}
                    {activeSettingModal === 'feedback' && (
                      <div className="space-y-3">
                        <div className={cn('rounded-2xl border border-violet-500/20 bg-violet-500/5 p-3.5', !vibrationSupported && 'opacity-55')}>
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 min-w-0"><Vibrate className="w-4 h-4 text-violet-500 shrink-0" /><span className="text-xs font-bold text-foreground">Vibration Feedback</span></div>
                            <SettingToggle checked={vibrationEnabled} onChange={updateVibrationEnabled} label="Vibration Feedback" disabled={!vibrationSupported} />
                          </div>
                          {vibrationSupported ? (
                            <label className="flex items-center justify-between gap-3 mt-3 text-xs font-semibold text-foreground"><span className="text-muted-foreground">Vibration Strength</span><select value={vibrationStyle} onChange={e => updateVibrationStyle(e.target.value as VibrationStyle)} disabled={!vibrationEnabled} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground disabled:opacity-50"><option value="subtle">Subtle</option><option value="standard">Standard</option><option value="strong">Strong</option></select></label>
                          ) : (
                            <div className="mt-2 flex items-start gap-2 text-[10px] leading-relaxed text-muted-foreground"><Info className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" /><span>Vibration isn’t available in this iPhone browser app. Nothing is wrong with your phone or attendance records. <button type="button" onClick={() => setShowVibrationInfo(v => !v)} className="font-bold text-primary underline underline-offset-2">{showVibrationInfo ? 'Hide details' : 'More info'}</button>{showVibrationInfo && <span className="block mt-1">iPhone Safari does not allow web apps to use the phone’s vibration control, so this option is unavailable here.</span>}</span></div>
                          )}
                        </div>
                        <div className="rounded-2xl border border-blue-500/20 bg-blue-500/5 p-3.5">
                          <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2 min-w-0"><Volume2 className="w-4 h-4 text-blue-500 shrink-0" /><span className="text-xs font-bold text-foreground">Confirmation Sound</span></div><SettingToggle checked={soundEnabled} onChange={updateSoundEnabled} label="Confirmation Sound" /></div>
                          <p className="mt-2 text-[10px] leading-relaxed text-muted-foreground">Short sound after saving or marking attendance. Phone silent mode and volume still apply.</p>
                          <label className="mt-3 flex items-center justify-between gap-3 text-xs font-semibold text-foreground"><span className="text-muted-foreground">Sound style</span><select value={soundStyle} onChange={e => updateSoundStyle(e.target.value as SoundStyle)} disabled={!soundEnabled} className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground disabled:opacity-50"><option value="soft">Soft</option><option value="bright">Bright</option><option value="low">Deep</option></select></label>
                          <label className="mt-3 flex items-center gap-3 text-xs font-semibold text-foreground"><span className="shrink-0 text-muted-foreground">Volume</span><input type="range" min="0" max="1" step="0.05" value={soundVolume} onChange={e => updateSoundVolume(Number(e.target.value))} disabled={!soundEnabled} className="compact-range flex-1" style={{ '--range-progress': `${soundVolume * 100}%` } as React.CSSProperties} aria-label="Confirmation sound volume" /><output className="w-10 text-right text-xs font-bold text-blue-500">{Math.round(soundVolume * 100)}%</output></label>
                        </div>
                        <button type="button" onClick={testConfirmationFeedback} className="action-button action-button--update w-full">Test Feedback</button>
                      </div>
                    )}
                    {activeSettingModal === 'notifications' && (
                      <div className="space-y-3">
                        <div className="rounded-2xl border border-blue-500/20 bg-blue-500/5 p-3.5 space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0"><p className="text-xs font-bold text-foreground">System Notifications</p><p className="text-[10px] text-muted-foreground mt-0.5">Choose the reminders and app updates you want on this device.</p></div>
                            <SettingToggle checked={systemNotificationsEnabled && notificationPermission === 'granted'} onChange={updateSystemNotificationsEnabled} label="System Notifications" disabled={notificationBusy} />
                          </div>
                          {notificationPermission === 'denied' && <p className="text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">Notifications are blocked on this device. Re-enable them in device settings, then return here.</p>}
                          {notificationPermission === 'insecure' && <p className="text-[10px] leading-relaxed text-muted-foreground">Notifications are available only from the secure Attendenz app.</p>}
                          {notificationPermission === 'default' && <p className="text-[10px] leading-relaxed text-muted-foreground">Allow Notifications to use the reminder choices below.</p>}
                          {notificationPermission !== 'granted' && notificationPermission !== 'denied' && notificationPermission !== 'unsupported' && notificationPermission !== 'insecure' && <button type="button" onClick={enableSystemNotifications} disabled={notificationBusy} className="action-button action-button--update action-button--compact w-full disabled:opacity-50">{notificationBusy ? 'Setting Up…' : 'Allow Notifications'}</button>}
                          {notificationPermission === 'granted' && !systemNotificationsEnabled && <p className="text-[10px] leading-relaxed text-muted-foreground">Permission is allowed, but System Notifications are off. Turn on the switch to use reminders.</p>}
                          {!reminderServiceConfigured && <p className="text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">The reminder service is not configured for this app build, so reminder choices are disabled.</p>}
                          {reminderServiceConfigured && notificationControlsDisabled && <p className="text-[10px] leading-relaxed text-muted-foreground">Reminder choices are disabled until Notifications are supported, allowed, and turned on for this device.</p>}
                          {systemNotificationsEnabled && notificationPermission === 'granted' && (
                            <>
                              {reminderServiceConfigured && reminderSyncStatus.state === 'synced' && <p className="text-[10px] font-bold text-emerald-500">Reminders synced for this device.</p>}
                              {reminderSyncStatus.state === 'offline' && <p className="text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">You are offline. Reminders will sync automatically when the connection returns.</p>}
                              {reminderSyncStatus.state === 'subscription-missing' && <p className="text-[10px] leading-relaxed text-amber-700 dark:text-amber-300">The browser push subscription is missing. Attendenz will try to repair it automatically.</p>}
                              {reminderSyncStatus.state === 'error' && <p className="text-[10px] leading-relaxed text-destructive">Reminder sync failed. Check your connection and reopen System Notifications to retry.</p>}
                            </>
                          )}
                        </div>
                        <NotificationGroupCard title="Attendance & Risk Reminders" description="Nightly, before-class, and unmarked-attendance alerts." expanded={Boolean(expandedNotificationGroups.attendance)} onExpand={() => toggleNotificationGroup('attendance')} children={ATTENDANCE_REMINDER_CHILDREN} disabled={notificationControlsDisabled} leadMinutes={notificationPreferences.leadMinutes} onLeadMinutesChange={value => updateNotificationPreference('leadMinutes', value)} nightlyReminderTime={notificationPreferences.nightlyReminderTime} onNightlyReminderTimeChange={value => updateNotificationPreference('nightlyReminderTime', value)} getChildChecked={key => Boolean(notificationPreferences[key])} onChildChange={(key, value) => updateNotificationToggle(key, value)} />
                        <NotificationGroupCard title="Daily Schedule Reminders" description="Upcoming schedule reminders." expanded={Boolean(expandedNotificationGroups.dailySchedule)} onExpand={() => toggleNotificationGroup('dailySchedule')} children={DAILY_SCHEDULE_CHILDREN} extraContent={<div className={cn('flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-background/50 p-2.5', notificationControlsDisabled && 'opacity-50')}><span className="min-w-0"><span className="block text-[11px] font-semibold text-foreground">Block Posting placement reminder</span><span className="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">Remote reminders one day before and on a placement’s end date if no later department is scheduled.</span></span><SettingToggle checked={notificationPreferences.blockPlacementReminder} onChange={value => updateNotificationPreference('blockPlacementReminder', value)} label="Block Posting placement reminder" disabled={notificationControlsDisabled} /></div>} disabled={notificationControlsDisabled} getChildChecked={key => Boolean(notificationPreferences[key])} onChildChange={(key, value) => updateNotificationToggle(key, value)} />
                        <NotificationGroupCard title="App & Data Changes" description="Local notifications for saved changes, transfers, and restores." expanded={Boolean(expandedNotificationGroups.activity)} onExpand={() => toggleNotificationGroup('activity')} children={ACTIVITY_CHILDREN} disabled={notificationControlsDisabled} getChildChecked={key => Boolean(notificationPreferences[key])} onChildChange={(key, value) => updateNotificationToggle(key, value)} />
                        <NotificationGroupCard title="App Updates" description="Local update notices and confirmations." expanded={Boolean(expandedNotificationGroups.updates)} onExpand={() => toggleNotificationGroup('updates')} children={UPDATE_CHILDREN} disabled={notificationControlsDisabled} getChildChecked={key => Boolean(notificationPreferences[key])} onChildChange={(key, value) => updateNotificationToggle(key, value)} />
                      </div>
                    )}


                    {activeSettingModal === 'theme' && (
                      <div className="space-y-4">
                        <div className="space-y-2"><p className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Theme mode</p>{(['system', 'light', 'dark'] as ThemePreference[]).map(option => <button key={option} type="button" onClick={() => { setThemePreference(option); localStorage.setItem('theme', option); applyThemePreference(option); }} className={cn('w-full flex items-center justify-between rounded-xl border p-3 text-left transition-colors', themePreference === option ? 'border-primary bg-primary/10 selection-option' : 'border-border/60 bg-muted/20 hover:bg-muted/40')}><span><span className="block text-xs font-bold text-foreground">{option === 'system' ? 'System' : option === 'light' ? 'Light' : 'Dark'}</span><span className="block text-[10px] text-muted-foreground mt-0.5">{option === 'system' ? 'Follow iPhone mode' : `Always use ${option} mode`}</span></span><span className={cn('text-[10px] font-extrabold uppercase', themePreference === option ? 'text-primary' : 'text-muted-foreground')}>{themePreference === option ? 'Selected' : 'Choose'}</span></button>)}</div>
                        <div className="grid grid-cols-2 gap-2 border-t border-border/50 pt-3">
                          <p className="col-span-2 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Appearance</p>
                          {(['default', 'green', 'orange', 'red'] as AccentTheme[]).map(option => (
                            <button key={option} type="button" onClick={() => { setAccentTheme(option); localStorage.setItem(ACCENT_THEME_KEY, option); applyAccentTheme(option); }} className={cn('flex min-h-16 w-full flex-col items-center justify-center rounded-xl border p-2 text-center transition-colors', option === 'default' ? (accentTheme === option ? 'border-primary bg-primary/10' : 'border-border/60 bg-muted/20 hover:bg-muted/40') : option === 'green' ? 'border-green-500/40 bg-green-500/5 text-green-700 hover:bg-green-500/10 dark:text-green-300' : option === 'orange' ? 'border-orange-500/40 bg-orange-500/5 text-orange-700 hover:bg-orange-500/10 dark:text-orange-300' : 'border-red-500/40 bg-red-500/5 text-red-700 hover:bg-red-500/10 dark:text-red-300', accentTheme === option && 'selection-option')}>
                              <span className="block text-xs font-bold text-foreground">{option === 'default' ? 'Default Appearance' : `${option[0].toUpperCase()}${option.slice(1)} Appearance`}</span>
                              <span className={cn('text-[10px] font-extrabold uppercase', accentTheme === option ? 'text-primary' : 'text-muted-foreground')}>{accentTheme === option ? 'Selected' : 'Choose'}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {activeSettingModal === 'navBarStyle' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {(['fixed', 'floating'] as NavBarStyle[]).map(option => (
                          <button
                            key={option}
                            type="button"
                            aria-pressed={navBarStyle === option}
                            onClick={() => { setNavBarStyleState(option); saveNavBarStyle(option); }}
                            className={cn('rounded-2xl border p-3 text-left transition-colors', navBarStyle === option ? 'border-primary bg-primary/5 selection-option' : 'border-border/60 bg-muted/10 hover:bg-muted/30')}
                          >
                            <div className={`nav-style-preview nav-style-preview--${option}`} aria-hidden="true">
                              <span className="nav-style-preview__page-line" />
                              <span className="nav-style-preview__page-line nav-style-preview__page-line--short" />
                              <span className="nav-style-preview__bar"><i /><i /><i /><i /><i /></span>
                            </div>
                            <span className="mt-2 flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-foreground">{option === 'fixed' ? 'Fixed (Default)' : 'Floating'}</span>
                              <span className="text-[9px] font-extrabold uppercase text-primary">{navBarStyle === option ? 'Selected' : 'Choose'}</span>
                            </span>
                            <span className="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">{option === 'fixed' ? 'Keep the navigation attached to the bottom edge.' : 'Use a rounded inset bar; it hides while scrolling down and returns when you scroll up.'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {activeSettingModal === 'font' && (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {(['system', 'lora', 'playfair', 'robotoMono', 'sourceCode', 'nunito', 'comfortaa', 'caveat', 'oswald', 'spaceGrotesk'] as FontPreference[]).map(option => {
                          const labels: Record<FontPreference, string> = { system: 'Attendenz Font (Default)', sf: 'SF Pro / iOS', inter: 'Inter', manrope: 'Manrope', nunito: 'Nunito', dmSans: 'DM Sans', jakarta: 'Plus Jakarta Sans', outfit: 'Outfit', lora: 'Lora Serif', spaceGrotesk: 'Space Grotesk', robotoMono: 'Roboto Mono', caveat: 'Caveat Handwritten', oswald: 'Oswald Condensed', playfair: 'Playfair Display', sourceCode: 'Source Code Pro', comfortaa: 'Comfortaa Rounded' };
                          const families: Record<FontPreference, string> = { system: 'inherit', sf: '-apple-system, BlinkMacSystemFont, sans-serif', inter: 'Inter', manrope: 'Manrope', nunito: 'Nunito', dmSans: 'DM Sans', jakarta: 'Plus Jakarta Sans', outfit: 'Outfit', lora: 'Lora', spaceGrotesk: 'Space Grotesk', robotoMono: 'Roboto Mono', caveat: 'Caveat', oswald: 'Oswald', playfair: 'Playfair Display', sourceCode: 'Source Code Pro', comfortaa: 'Comfortaa' };
                          return <button key={option} type="button" onClick={() => { setFontPreference(option); localStorage.setItem(FONT_KEY, option); applyFontPreference(option); }} className={cn('flex min-h-16 w-full flex-col items-center justify-center rounded-xl border p-2 text-center transition-colors', fontPreference === option ? 'border-primary bg-primary/10 selection-option' : 'border-border/60 bg-muted/20 hover:bg-muted/40')}><span className="block text-sm font-bold text-foreground" style={{ fontFamily: families[option] }}>{labels[option]}</span><span className="mt-0.5 block text-[10px] text-muted-foreground">{fontPreference === option ? 'Selected' : 'Choose this font'}</span></button>;
                        })}
                      </div>
                    )}
                    {activeSettingModal === 'preferredPc' && (
                      <div className="space-y-4">
                        <div className="bg-muted/30 p-3.5 rounded-2xl border border-border/50 space-y-2">
                          <p className="text-xs text-muted-foreground leading-relaxed">Select your target attendance threshold. This percentage is used to compute required and missable classes across all subjects.</p>
                          <div className="flex items-center justify-between pt-1">
                            <span className="text-xs font-medium text-muted-foreground">Current Target:</span>
                            <span className="text-sm font-extrabold text-primary">{formatPercentage(preferredPercentage)}</span>
                          </div>
                        </div>
                        <div>
                          <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground block mb-2">Select Target Percentage</label>
                          <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                            {[50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100].map((pct) => (
                              <button key={pct} type="button" onClick={() => setPendingPct(pct)} className={cn("action-button action-button--compact w-full", (pendingPct ?? preferredPercentage) === pct ? "action-button--update" : "action-button--neutral", (pendingPct ?? preferredPercentage) === pct && "selection-option")}>
                                {formatPercentage(pct)}
                              </button>
                            ))}
                          </div>
                        </div>
                        {pendingPct !== null && (
                          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-left space-y-2">
                            <p className="text-xs font-bold text-foreground">Apply {formatPercentage(pendingPct)} target?</p>
                            <p className="text-[11px] text-muted-foreground">All subjects and wards in this curriculum will use this threshold.</p>
                            <div className="flex gap-2"><button type="button" onClick={() => setPendingPct(null)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={() => { setPreferredPercentage(pendingPct); void recordDashboardActivity(`Changed preferred percentage to ${pendingPct}%`, 'percentage'); setPendingPct(null); }} className="action-button action-button--save flex-1">Apply</button></div>
                          </div>
                        )}
                      </div>
                    )}
                    {activeSettingModal === 'snapshot' && (
                      <div className="space-y-3">
                        {snapshotToRestore ? (
                          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-left space-y-3">
                            <h4 className="text-sm font-bold text-foreground">Restore This Snapshot?</h4>
                            <p className="text-xs text-muted-foreground leading-relaxed">{snapshotToRestore.label} · {snapshotToRestore.timestamp}. Current data will be replaced by this backup point.</p>
                            <div className="flex gap-2"><button type="button" onClick={() => setSnapshotToRestore(null)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={() => { const id = snapshotToRestore.id; setSnapshotToRestore(null); handleRestoreSnapshot(id); }} className="action-button action-button--transfer flex-1">Restore</button></div>
                          </div>
                        ) : snapshotToDelete ? (
                          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-left space-y-3">
                            <h4 className="text-sm font-bold text-foreground">Delete This Snapshot?</h4>
                            <p className="text-xs text-muted-foreground leading-relaxed">This removes only the selected snapshot. Your active curriculum data is not changed.</p>
                            <div className="flex gap-2"><button type="button" onClick={() => setSnapshotToDelete(null)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={handleDeleteSnapshot} className="action-button action-button--danger flex-1">Delete</button></div>
                          </div>
                        ) : (
                        <>
                        <div className="flex items-center justify-between bg-muted/30 p-2.5 rounded-xl border border-border/50">
                          <span className="text-xs font-medium text-foreground">Create Instant State Snapshot</span>
                          <button type="button" onClick={handleTakeSnapshot} className="action-button action-button--transfer">Take Snapshot</button>
                        </div>
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <button onClick={() => setShowSnapshotsList(!showSnapshotsList)} className="action-button action-button--neutral w-full">
                            <span>Saved ({snapshots.length})</span>
                          </button>
                          <button onClick={handleClearCache} className="action-button action-button--warning w-full">
                            <span>Clear Cache</span>
                          </button>
                        </div>
                        {showSnapshotsList && (
                          <div className="pt-2 border-t border-border/40 space-y-2">
                            {snapshots.length === 0 ? (
                              <p className="text-xs text-muted-foreground text-center py-2">No snapshots saved yet.</p>
                            ) : (
                              snapshots.map(s => (
                                <div key={s.id} className="flex items-center justify-between p-2.5 rounded-xl bg-background border border-border/60">
                                  <div className="min-w-0">
                                    <p className="text-xs font-medium text-foreground truncate">{s.label}</p>
                                    <p className="text-[10px] text-muted-foreground">{s.timestamp}</p>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button type="button" onClick={() => setSnapshotToRestore(s)} className="action-button action-button--transfer action-button--icon action-button--compact" title="Restore Snapshot" aria-label={`Restore snapshot: ${s.label}`}>
                                      <RefreshCw className="w-3 h-3" />
                                    </button>
                                    <button type="button" onClick={() => setSnapshotToDelete(s)} className="action-button action-button--danger action-button--icon action-button--compact" title="Delete Snapshot" aria-label={`Delete snapshot: ${s.label}`}>
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                        {snapshotMsg && (<p className="text-xs font-semibold text-center text-primary bg-primary/10 py-2 rounded-xl">{snapshotMsg}</p>)}
                        </>
                        )}
                      </div>
                    )}
                    {activeSettingModal === 'export' && (
                      <div className="space-y-3 text-left">
                        {busy && <p className="text-xs font-semibold text-center text-primary bg-primary/10 py-2 rounded-xl">{busy}</p>}
                        <p className="text-xs text-muted-foreground leading-relaxed">Export your attendance records, subject statistics, and ward rotations in clean, printable formats.</p>
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Supported Formats</label>
                          <div className="grid grid-cols-3 gap-2">
                            <button type="button" onClick={() => setExportFormat('pdf')} className={cn("action-button action-button--compact w-full", exportFormat === 'pdf' ? "action-button--warning" : "action-button--neutral")}>
                              <FileText className="w-3.5 h-3.5" /><span>PDF (.pdf)</span>
                            </button>
                            <button type="button" onClick={() => setExportFormat('excel')} className={cn("action-button action-button--compact w-full", exportFormat === 'excel' ? "action-button--save" : "action-button--neutral")}>
                              <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel (.xlsx)</span>
                            </button>
                            <button type="button" onClick={() => setExportFormat('csv')} className={cn("action-button action-button--compact w-full", exportFormat === 'csv' ? "action-button--transfer" : "action-button--neutral")}>
                              <Download className="w-3.5 h-3.5" /><span>CSV (.csv)</span>
                            </button>
                          </div>
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">Export Scope</label>
                          <select value={exportScope} onChange={(e) => setExportScope(e.target.value as any)} className="w-full bg-muted/50 border border-border/80 rounded-xl px-3 py-2 text-xs font-bold text-foreground outline-none focus:ring-2 focus:ring-primary/20">
                            <option value="complete">Complete Attendance (All Categories)</option>
                            <option value="subject">Category-wise Filter</option>
                            <option value="custom">Custom Date Range</option>
                            <option value="semester">Semester / Academic Period</option>
                          </select>
                        </div>
                        {exportScope === 'subject' && (
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold text-muted-foreground">Select Attendance Category</label>
                            <select value={exportSelectedCategory} onChange={(e) => setExportSelectedCategory(e.target.value)} className="w-full bg-muted/50 border border-border/80 rounded-xl px-3 py-2 text-xs font-semibold text-foreground outline-none">
                              <option value="">-- Choose Category --</option>
                              <option value="academic">Academic (Lectures & Integrated)</option>
                              <option value="clinical">Clinical (Ward & SGT)</option>
                              {(blockPosting.config.logbookEnabled || blockPosting.config.placements.length > 0 || Object.keys(blockPosting.attendance).length > 0) && <option value="block">Block Posting</option>}
                            </select>
                            <p className="text-[9px] leading-relaxed text-muted-foreground">Academic and Clinical include subjects you added in those areas. Saved Block Posting records remain exportable when Logbook is off.</p>
                          </div>
                        )}
                        {exportScope === 'custom' && (
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] font-bold text-muted-foreground block mb-1">Start Date</label>
                              <input type="date" value={exportStartDate} onChange={(e) => setExportStartDate(e.target.value)} className="w-full bg-muted/50 border border-border/80 rounded-xl px-2.5 py-1.5 text-center text-xs font-semibold text-foreground" />
                            </div>
                            <div>
                              <label className="text-[10px] font-bold text-muted-foreground block mb-1">End Date</label>
                              <input type="date" value={exportEndDate} onChange={(e) => setExportEndDate(e.target.value)} className="w-full bg-muted/50 border border-border/80 rounded-xl px-2.5 py-1.5 text-center text-xs font-semibold text-foreground" />
                            </div>
                          </div>
                        )}
                        {exportScope === 'semester' && (
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold text-muted-foreground">Academic Period</label>
                            <select value={exportSemester} onChange={(e) => setExportSemester(e.target.value)} className="w-full bg-muted/50 border border-border/80 rounded-xl px-3 py-2 text-xs font-semibold text-foreground outline-none">
                              <option value="Current Month">Current Month</option>
                              <option value="Last 3 Months">Last 3 Months</option>
                              <option value="Full Academic Term">Full Academic Term / Year</option>
                            </select>
                          </div>
                        )}
                         <button type="button" onClick={handleExecuteExport} className="action-button action-button--transfer w-full mt-2">
                          <Download className="w-4 h-4" />
                          <span>Export {exportFormat.toUpperCase()} Report</span>
                        </button>
                        {exportMsg && (
                          <p className="text-xs font-semibold text-center text-amber-500 bg-amber-500/10 border border-amber-500/20 py-2 rounded-xl mt-2">{exportMsg}</p>
                        )}
                      </div>
                    )}
                    {activeSettingModal === 'dataProtection' && (
                      <div className="space-y-3 text-left">
                        {showDeleteDataDialog ? (
                          <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-4 space-y-3">
                            <h4 className="text-sm font-bold text-foreground">Delete All App Data?</h4>
                            <p className="text-xs text-muted-foreground leading-relaxed">This permanently erases attendance, routines, snapshots, profile data, target settings, and setup state. Export a backup first if you are unsure.</p>
                            <div className="flex gap-2"><button type="button" onClick={() => setShowDeleteDataDialog(false)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={handleDeleteAllData} className="action-button action-button--danger flex-1">Yes, Delete Everything</button></div>
                          </div>
                        ) : (
                        <>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {runtimeStorageInfo.isPersistent
                            ? "Persistent local storage is active. Your records are protected against browser cache eviction."
                            : "Your app data is stored locally on this device."}
                        </p>
                        <div className="p-3 bg-muted/40 rounded-2xl border border-border/50 space-y-1">
                          <p className="text-[10px] uppercase font-extrabold text-muted-foreground">Storage Engine</p>
                          <p className="text-xs font-bold text-foreground">IndexedDB Database (AttendenzDatabase) · {runtimeStorageInfo.techTitle}</p>
                        </div>
                        <div className="p-3 bg-muted/40 rounded-2xl border border-border/50 space-y-1">
                          <p className="text-[10px] uppercase font-extrabold text-muted-foreground">Persistent Storage Permission</p>
                          <div className="flex items-center justify-between gap-2">
                            <span className={cn("font-bold text-[11px]", runtimeStorageInfo.isPersistent ? "text-emerald-500" : "text-amber-500")}>
                              {runtimeStorageInfo.isPersistent ? 'Granted ✓' : 'Not Granted (Default Browser Policy)'}
                            </span>
                            {!runtimeStorageInfo.isPersistent && (
                              <button type="button" onClick={async () => {
                                const granted = await requestPersistentStorage();
                                if (granted) {
                                  setRuntimeStorageInfo(prev => ({ ...prev, isPersistent: true, techTitle: 'IndexedDB + Persistent Storage Granted' }));
                                  import("sonner").then(({ toast }) => toast.info('Persistent storage granted!'));
                                } else {
                                  import("sonner").then(({ toast }) => toast.info('Browser kept standard storage policy. Install app as PWA to grant persistent storage.'));
                                }
                              }} className="action-button action-button--transfer action-button--compact shrink-0">
                                Request Permission
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="p-3 bg-muted/40 rounded-2xl border border-border/50 space-y-1">
                          <p className="text-[10px] uppercase font-extrabold text-muted-foreground">Approximate Storage Used</p>
                          <p className="font-bold text-foreground">{runtimeStorageInfo.usedMB} used of {runtimeStorageInfo.quotaMB} estimated quota</p>
                        </div>
                        <div className="p-3 bg-amber-500/10 rounded-2xl border border-amber-500/20 text-muted-foreground text-[11px] leading-relaxed flex items-start gap-2">
                          <Info className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                          <div>
                            <strong className="text-foreground font-bold">Privacy & Storage Note:</strong> Your attendance logs and schedules are stored 100% locally on this device. Browsers may clear un-persisted cache if device storage becomes low. Regular backups are recommended.
                          </div>
                        </div>
                        </>
                        )}
                      </div>
                    )}
                  </div>
        </ModalSheet>

          <ModalSheet open={Boolean(notificationRecovery)} onClose={() => setNotificationRecovery(null)} ariaLabel="Notification recovery" maxWidth="max-w-sm" header={notificationRecovery ? <div className="text-center"><h3 className="text-sm font-bold text-foreground">{notificationRecovery.title}</h3><p className="mt-1 text-[10px] text-muted-foreground">Review notification recovery options.</p></div> : undefined} bodyClassName="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-3" zIndexClassName="z-[170]">
                  {notificationRecovery && <p className="text-xs leading-relaxed text-muted-foreground text-center">{notificationRecovery.message}</p>}
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setNotificationRecovery(null)} className="action-button action-button--cancel flex-1 min-h-10">Close</button>
                    {notificationRecovery?.action && <button type="button" onClick={() => { const action = notificationRecovery?.action; setNotificationRecovery(null); if (action === 'enable') void enableSystemNotifications(); }} className="action-button action-button--update flex-1 min-h-10">{notificationRecovery?.action === 'settings' ? 'I’ll Check Settings' : 'Try Again'}</button>}
                  </div>
        </ModalSheet>

          <ModalSheet open={nightlyReminderNotice} onClose={() => setNightlyReminderNotice(false)} ariaLabel="Nightly reminder updated" maxWidth="max-w-sm" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">Nightly reminder time updated</h3><p className="mt-1 text-[10px] text-muted-foreground">Your new time applies from the next nightly reminder.</p></div>} bodyClassName="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-3" zIndexClassName="z-[175]">
                  <button type="button" onClick={() => setNightlyReminderNotice(false)} className="action-button action-button--cancel w-full min-h-10">Got it</button>
        </ModalSheet>

          {/* 5. Danger Zone */}
          <div className="contents">
            <StickySectionLabel label="Danger Zone" stackIndex={4} zClass="z-30" />
            <div className="bg-destructive/5 backdrop-blur-xl border border-destructive/40 rounded-2xl shadow-md shadow-destructive/10 overflow-hidden">
              <SettingRow icon={<Trash2 className="w-4 h-4" />} title="Delete All App’s Data" description="Permanently erase data from every curriculum" tone="danger" onClick={() => setShowDeleteDataDialog(true)} />
            </div>
          </div>
      </div>
      {/* All dialogs remain as before */}
      <ModalSheet open={showUpdatePrompt && isUpdateAvailable && updatePhase === 'none'} onClose={() => setShowUpdatePrompt(false)} ariaLabel="Update available" labelledBy="settings-update-title" maxWidth="max-w-lg" header={<div className="text-center"><h3 id="settings-update-title" className="text-sm font-bold text-foreground">Update Available</h3><p className="mt-1 text-[10px] text-muted-foreground">Review the available app update.</p></div>} bodyClassName="p-6 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/10 flex items-center justify-center shrink-0 border border-amber-500/20"><Download className="w-5 h-5 text-amber-500" /></div>
                <div className="text-left">
                  <h3 id="settings-update-title" className="text-base font-bold text-foreground leading-tight">Update to <span className="text-emerald-400">v{serverVersion}</span> (Stable)</h3>
                  <p className="text-[11px] text-muted-foreground font-medium">Full App Backup Recommended</p>
                </div>
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed text-left">We recommend creating a <strong className="text-foreground">Full App Backup</strong> before updating to ensure all your attendance records and preferences remain 100% safe.</p>
              <div className="flex flex-col gap-2 pt-1">
                <button type="button" onClick={() => handleApplyUpdate(true)} className="action-button action-button--transfer w-full">
                  <Download className="w-4 h-4" /><span>Backup & Update</span>
                </button>
                <button type="button" onClick={() => handleApplyUpdate(false)} className="action-button action-button--neutral w-full">Update without Backup</button>
                <button type="button" onClick={() => { localStorage.setItem('att_update_gate_dismissed_release', `${serverVersion}:${serverBuildRevision}`); setShowUpdatePrompt(false); }} className="action-button action-button--cancel w-full">Remind Later</button>
              </div>
        </ModalSheet>

      <ModalSheet open={updatePhase !== 'none'} onClose={() => undefined} ariaLabel="Update progress" labelledBy="settings-progress-title" maxWidth="max-w-lg" header={<div className="text-center"><h3 id="settings-progress-title" className="text-sm font-bold text-foreground">Updating App</h3><p className="mt-1 text-[10px] text-muted-foreground">Please wait while the update completes.</p></div>} bodyClassName="flex flex-col items-center justify-center gap-4 p-8 text-center" zIndexClassName="z-[140]">
              <UpdateProgressSlider phase={updatePhase === 'none' ? 'downloading' : updatePhase} complete={progressComplete} />
              <p className="text-[10px] text-muted-foreground">{updatePhase === 'backing' ? 'Securing your attendance records & preferences…' : updatePhase === 'completed' ? 'The app will load the Welcome Screen shortly.' : 'Please keep the app open while the update completes.'}</p>
        </ModalSheet>

      <ModalSheet open={showDeleteDataDialog} onClose={() => setShowDeleteDataDialog(false)} ariaLabel="Delete all app data" maxWidth="max-w-sm" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">Delete All App Data?</h3><p className="mt-1 text-[10px] text-destructive">This action cannot be undone.</p></div>} bodyClassName="p-6 space-y-4" zIndexClassName="z-[150]">
              <div className="flex items-center gap-3"><div className="w-10 h-10 rounded-2xl bg-destructive/15 flex items-center justify-center shrink-0"><Trash2 className="w-5 h-5 text-destructive" /></div><p className="text-xs text-destructive font-semibold">Irreversible action confirmation.</p></div>
              <p className="text-xs text-muted-foreground leading-relaxed">This permanently erases <strong className="text-foreground">attendance records, routines, all curriculum data, snapshots, profile data, target settings, and setup state</strong>. Export a backup first if you are unsure.</p>
              <div className="flex gap-2"><button type="button" onClick={() => setShowDeleteDataDialog(false)} className="action-button action-button--cancel flex-1">Cancel</button><button type="button" onClick={handleDeleteAllData} className="action-button action-button--danger flex-1">Yes, Delete Everything</button></div>
        </ModalSheet>

      <ModalSheet open={isEditingName} onClose={() => setIsEditingName(false)} ariaLabel="Edit name" maxWidth="max-w-sm" header={<div className="text-center"><h3 className="text-sm font-bold text-foreground">Edit Name</h3><p className="mt-1 text-[10px] text-muted-foreground">Update your display name.</p></div>} bodyClassName="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-3" zIndexClassName="z-[130]" style={{ paddingBottom: `calc(1rem + env(safe-area-inset-bottom) + ${identityKeyboardInset}px)` }}>
              <div><p className="text-xs text-muted-foreground">Your display name is stored locally.</p></div>
              <input ref={nameInputRef} type="text" value={nameInput} onChange={e => setNameInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleSaveName(); }} onFocus={() => window.setTimeout(() => nameInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80)} className="w-full bg-muted px-3 py-2.5 rounded-xl text-sm font-bold text-foreground outline-none border border-primary/40 focus:ring-2 focus:ring-primary/20" autoFocus />
              <div className="flex gap-2">
                <button type="button" onClick={() => setIsEditingName(false)} className="action-button action-button--cancel flex-1">Cancel</button>
                <button type="button" onClick={handleSaveName} className="action-button action-button--save flex-1">Save</button>
              </div>
        </ModalSheet>
    </Layout>
  );
}
