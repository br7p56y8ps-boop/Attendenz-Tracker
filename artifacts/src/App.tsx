import React, { lazy, Suspense, useEffect, useState } from 'react';
import { applyAccentTheme, applyFontPreference, applyThemePreference, readAccentTheme, readFontPreference, readThemePreference } from '@/lib/theme';
import { applyNavBarStyle, readNavBarStyle } from '@/lib/uiPreferences';
import { Route, Switch, Router as WouterRouter } from 'wouter';
import { AttendanceProvider } from '@/contexts/AttendanceContext';
import { BlockPostingProvider } from '@/contexts/BlockPostingContext';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { CustomDataProvider } from '@/contexts/CustomDataContext';
import { useCustomData } from '@/contexts/CustomDataContext';
import { initStorageAndMigrate, flushStorageWrites, storageRemoveItem, storageRemoveItemChecked, storageSetItem, recoverPendingDeleteAll } from '@/lib/idb';
import { ensureCurriculumMigration } from '@/lib/curriculumStore';
import { WhatsNewPopup } from '@/components/WhatsNewPopup';
import { restoreSnapshot } from '@/utils/snapshotUtils';
import { useUpdateFlow, UpdateModal, UpdateOverlay } from '@/utils/useUpdateFlow';
import { ReminderSyncProvider } from '@/lib/webPushSync';
import { notifyUpdateCompleted } from '@/lib/webPush';
import { APP_VERSION } from '@/lib/appVersion';
const WelcomeVideoScreen = lazy(() => import('@/components/video/WelcomeVideoScreen'));
const Home = lazy(() => import('@/pages/Home'));
const Subjects = lazy(() => import('@/pages/Subjects'));
const Manage = lazy(() => import('@/pages/Manage'));
const Timetable = lazy(() => import('@/pages/Timetable'));
const Settings = lazy(() => import('@/pages/Settings'));
const BlockPosting = lazy(() => import('@/pages/BlockPosting'));
const Login = lazy(() => import('@/pages/Login'));
const NotFound = lazy(() => import('@/pages/not-found'));

const PageFallback = () => <div className="min-h-screen flex items-center justify-center text-sm text-muted-foreground">Initialising…</div>;

const HAS_SEEN_WELCOME_KEY = 'att_has_seen_welcome_v1';
const UPDATE_GATE_DISMISSED_RELEASE_KEY = 'att_update_gate_dismissed_release';
function AuthGate() {
  const { isLoggedIn } = useAuth();
  const { isUpdateAvailable, online, serverVersion, serverBuildRevision, serverSummary, updatePhase, progressComplete, applyUpdate } = useUpdateFlow();
  const releaseKey = `${serverVersion}:${serverBuildRevision}`;
  const [gateDismissed, setGateDismissed] = useState<boolean>(() => localStorage.getItem(UPDATE_GATE_DISMISSED_RELEASE_KEY) === releaseKey);
  useEffect(() => {
    setGateDismissed(localStorage.getItem(UPDATE_GATE_DISMISSED_RELEASE_KEY) === releaseKey);
  }, [releaseKey]);

  if (!isLoggedIn) return <Suspense fallback={<PageFallback />}><Login /></Suspense>;
  // Pre-Home gate: block BEFORE Home renders (not an overlay on Home)
  const showGate = isUpdateAvailable && online && !gateDismissed;

  return (
    <>
      <WhatsNewPopup />
      {showGate ? (
        <>
          <UpdateModal
            open={updatePhase === 'none'}
            serverVersion={serverVersion}
            summary={serverSummary}
            onRemind={() => { localStorage.setItem(UPDATE_GATE_DISMISSED_RELEASE_KEY, releaseKey); setGateDismissed(true); }}
            onUpdate={(b) => applyUpdate(b)}
          />
          <UpdateOverlay phase={updatePhase} progressComplete={progressComplete} />
        </>
      ) : (
        <Suspense fallback={<PageFallback />}>
          <Switch>
            <Route path="/" component={Home} />
            <Route path="/subjects" component={Subjects} />
            <Route path="/add-new" component={Manage} />
            <Route path="/calendar" component={Timetable} />
            <Route path="/account" component={Settings} />
            <Route path="/block-posting" component={BlockPosting} />
            <Route component={NotFound} />
          </Switch>
        </Suspense>
      )}
    </>
  );
}

function MainAppFlow() {
  const [arrivedAfterUpdate] = useState<boolean>(() => localStorage.getItem('att_just_updated') === 'true');
  const { setWhatsNewOpen } = useCustomData();
  const [restoreError, setRestoreError] = useState(false);
  const [showWelcome, setShowWelcome] = useState<boolean>(() => {
    const justUpdated = localStorage.getItem('att_just_updated') === 'true';
    const hasSeenWelcome = localStorage.getItem(HAS_SEEN_WELCOME_KEY) === 'true';
    return justUpdated || !hasSeenWelcome;
  });

  if (restoreError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-base font-extrabold text-foreground">Recovery could not be completed</h1>
        <p className="max-w-sm text-sm text-muted-foreground">Your recovery snapshot is preserved. Retry recovery before continuing.</p>
        <button type="button" className="rounded-lg border border-primary px-4 py-2 text-sm font-bold text-foreground" onClick={() => setRestoreError(false)}>Retry Recovery</button>
      </div>
    );
  }

  if (showWelcome) {
    return (
      <Suspense fallback={<PageFallback />}>
      <WelcomeVideoScreen
        onBeginExit={() => {
          // Do not clear the update gate before a pending backup restore completes.
          const pendingRestore = localStorage.getItem('att_pending_update_restore');
          const justUpdated = localStorage.getItem('att_just_updated') === 'true';
          if (!pendingRestore) {
            storageSetItem(HAS_SEEN_WELCOME_KEY, 'true');
            if (justUpdated) {
              storageRemoveItem('att_pwa_update_ready');
              storageRemoveItem('att_pwa_latest_version');
              storageRemoveItem('att_pwa_update_summary');
              storageRemoveItem('att_pwa_latest_release_notes');
            }
            storageRemoveItem('att_just_updated');
          }
        }}
        onComplete={async () => {
          const pendingRestoreId = localStorage.getItem('att_pending_update_restore');
          if (pendingRestoreId) {
            let restored = false;
            try { restored = await restoreSnapshot(pendingRestoreId); } catch (e) {}
            if (!restored) {
              setRestoreError(true);
              return;
            }
            try {
              await storageRemoveItemChecked('att_pending_update_restore');
            } catch (e) {
              setRestoreError(true);
              return;
            }
            await storageSetItem(HAS_SEEN_WELCOME_KEY, 'true');
            await storageRemoveItem('att_just_updated');
            await storageRemoveItem('att_pwa_update_ready');
            await storageRemoveItem('att_pwa_latest_version');
            await storageRemoveItem('att_pwa_update_summary');
            await storageRemoveItem('att_pwa_latest_release_notes');
            if (arrivedAfterUpdate) void notifyUpdateCompleted(APP_VERSION);
            window.location.reload();
            return;
          }
          await storageSetItem(HAS_SEEN_WELCOME_KEY, 'true');
          await storageRemoveItem('att_just_updated');
          if (arrivedAfterUpdate) void notifyUpdateCompleted(APP_VERSION);
          if (arrivedAfterUpdate) setWhatsNewOpen(true);
          setShowWelcome(false);
        }}
      />
      </Suspense>
    );
  }

  return <AuthGate />;
}

export default function App() {
  const [storageReady, setStorageReady] = useState(false);
  const [storageInitError, setStorageInitError] = useState<string | null>(null);
  const [storageProgress, setStorageProgress] = useState('Initialising…');
  useEffect(() => {
    const flushOnHide = () => { if (document.visibilityState === 'hidden') void flushStorageWrites(); };
    window.addEventListener('pagehide', flushOnHide);
    document.addEventListener('visibilitychange', flushOnHide);
    return () => {
      window.removeEventListener('pagehide', flushOnHide);
      document.removeEventListener('visibilitychange', flushOnHide);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    recoverPendingDeleteAll((label) => { if (alive) setStorageProgress(label); })
      .then(() => initStorageAndMigrate())
      .then(() => { ensureCurriculumMigration(); if (alive) setStorageReady(true); })
      .catch((error) => { if (alive) setStorageInitError(error instanceof Error ? error.message : 'Storage could not be initialized.'); });

    const applyCurrentTheme = () => {
      applyThemePreference(readThemePreference());
      applyAccentTheme(readAccentTheme());
      applyFontPreference(readFontPreference());
      applyNavBarStyle(readNavBarStyle());
    };
    applyCurrentTheme();
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if (readThemePreference() === 'system') applyCurrentTheme();
    };
    mediaQuery.addEventListener?.('change', onSystemThemeChange);
    return () => {
      alive = false;
      mediaQuery.removeEventListener?.('change', onSystemThemeChange);
    };
  }, []);

  if (!storageReady) return <div className="min-h-screen flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><span>{storageProgress}</span>{storageInitError && <><span className="text-center px-6">{storageInitError}</span><button type="button" className="rounded-lg border border-primary px-3 py-2 text-foreground" onClick={() => window.location.reload()}>Retry</button></>}</div>;

  return (
    <>
      <AuthProvider>
      <CustomDataProvider>
        <BlockPostingProvider>
          <AttendanceProvider>
            <ReminderSyncProvider>
              <WouterRouter base={import.meta.env.BASE_URL?.replace(/\/$/, '') || ''}>
                <MainAppFlow />
              </WouterRouter>
            </ReminderSyncProvider>
          </AttendanceProvider>
        </BlockPostingProvider>
      </CustomDataProvider>
      </AuthProvider>
    </>
  );
}
