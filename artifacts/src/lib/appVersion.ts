import releaseConfig from '../../release.config.json';
import releaseNotes from '../../release-notes.json';

export type ReleaseType = 'major' | 'minor';
export type UpdateMode = 'manual' | 'automatic';

export const APP_VERSION = releaseConfig.version;
export const BUILD_REVISION = __ATTENDENZ_BUILD_REVISION__;
export const PWA_CACHE_NAME = `attendenz-shell-v${APP_VERSION}-r2-${BUILD_REVISION}`;
export const LATEST_VERSION = APP_VERSION;
export const RELEASE_TYPE: ReleaseType = releaseConfig.releaseType as ReleaseType;
export const UPDATE_MODE: UpdateMode = releaseConfig.updateMode as UpdateMode;
export const UPDATE_PROTOCOL = releaseConfig.updateProtocol as number;
export const AUTOMATIC_FROM_VERSION = releaseConfig.automaticFromVersion as string;

export interface WhatsNewItem {
  title: string;
  summary: string;
  details?: string;
}

export interface ReleaseNotes {
  upgrades: WhatsNewItem[];
  fixes: WhatsNewItem[];
}

export const PENDING_RELEASE_NOTES_KEY = 'att_pwa_latest_release_notes';

function isWhatsNewItem(value: unknown): value is WhatsNewItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 200
    && typeof item.summary === 'string' && item.summary.trim().length > 0 && item.summary.length <= 3000
    && (item.details === undefined || (typeof item.details === 'string' && item.details.length <= 8000));
}

export function isReleaseNotes(value: unknown): value is ReleaseNotes {
  if (!value || typeof value !== 'object') return false;
  const notes = value as Record<string, unknown>;
  return Array.isArray(notes.upgrades) && notes.upgrades.length <= 40 && notes.upgrades.every(isWhatsNewItem)
    && Array.isArray(notes.fixes) && notes.fixes.length <= 40 && notes.fixes.every(isWhatsNewItem);
}

export function getPendingReleaseNotes(version: string): ReleaseNotes | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(PENDING_RELEASE_NOTES_KEY);
    if (!stored) return null;
    const pending = JSON.parse(stored) as { version?: unknown; notes?: unknown };
    return pending.version === version && isReleaseNotes(pending.notes) ? pending.notes : null;
  } catch {
    return null;
  }
}

const FALLBACK_RELEASE_NOTES: ReleaseNotes = {
  upgrades: [
    { title: 'Reliable offline app shell', summary: 'The installed release remains available when the network is unavailable.' },
    { title: 'Protected local data', summary: 'Attendance records and preferences continue to use durable storage safeguards.' },
    { title: 'Clearer progress feedback', summary: 'Long-running backup and update actions show their current stage.' },
    { title: 'Improved navigation', summary: 'Home, Manage, Reports, and Settings remain organized for daily use.' },
    { title: 'Theme-aware interface', summary: 'Light and dark themes retain consistent contrast and visual hierarchy.' },
  ],
  fixes: [
    { title: 'Safer updates', summary: 'The application does not switch versions without an explicit user action.' },
    { title: 'Backup safeguards', summary: 'Recovery markers help protect data during interrupted update flows.' },
    { title: 'Notification accuracy', summary: 'Reminder exclusions remain applied to classes that are Off or Completed.' },
    { title: 'Upcoming filters', summary: 'Upcoming class views continue to filter completed items correctly.' },
    { title: 'Responsive layouts', summary: 'Dialogs and cards remain usable across mobile and desktop widths.' },
  ],
};

export function getReleaseNotes(version: string): ReleaseNotes {
  const notes = (releaseNotes as Record<string, ReleaseNotes>)[version];
  return notes && Array.isArray(notes.upgrades) && Array.isArray(notes.fixes) ? notes : FALLBACK_RELEASE_NOTES;
}

function compareReleaseVersions(a: string, b: string): number {
  const left = a.split('.').map(part => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map(part => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if ((left[index] || 0) !== (right[index] || 0)) return (left[index] || 0) - (right[index] || 0);
  }
  return 0;
}

export function getPreviousReleaseNotes(version: string): { version: string; notes: ReleaseNotes } | null {
  const previousVersion = Object.keys(releaseNotes as Record<string, ReleaseNotes>)
    .filter(candidate => compareReleaseVersions(candidate, version) < 0)
    .sort(compareReleaseVersions)
    .at(-1);
  return previousVersion ? { version: previousVersion, notes: getReleaseNotes(previousVersion) } : null;
}

export const WHATS_NEW_UPGRADES = getReleaseNotes(APP_VERSION).upgrades;
export const WHATS_NEW_FIXES = getReleaseNotes(APP_VERSION).fixes;

export const FEATURES_UPDATED = [
  {
    emoji: '🧭',
    title: 'Curriculum and Navigation',
    desc: 'Independent workspaces, named Custom routines, active-first curriculum switching, persistent Home controls, and ordered section navigation.',
  },
  {
    emoji: '🧰',
    title: 'Manage, Timetable, and Reports',
    desc: 'Active-workspace editing, clearer routine transfer, responsive mobile controls, rotation browsing, attendance statistics, and on-demand report exports.',
  },
  {
    emoji: '🛡️',
    title: 'Offline Safety and Settings',
    desc: 'Protected local storage, safer recovery flows, system-aware themes, Feedback & Sounds controls, and reversible System Notifications.',
  },
];

export const RELEASE_NOTES = {
  version: APP_VERSION,
  summary: releaseConfig.summary,
};
