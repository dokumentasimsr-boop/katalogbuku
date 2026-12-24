import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, setInMemoryAuthToken } from './client/api.ts';
import {
  getGoogleAccessToken,
  initGoogleAuth,
  signInWithGoogleSheets,
  subscribeGoogleAuth,
} from './client/googleAuth.ts';
import { ROLE_PERMISSIONS, type AuthUser } from './shared/types.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from './shared/branding.ts';
import { ToastProvider, useToast } from './client/components/ToastContext.tsx';
import { Layout, type NavKey } from './client/components/Layout.tsx';
import type { SheetsStatusData } from './client/components/SheetsSyncPanel.tsx';
import { OpacPage } from './client/pages/OpacPage.tsx';
import { AuthPage } from './client/pages/AuthPage.tsx';
import { DashboardPage } from './client/pages/DashboardPage.tsx';
import { CatalogPage } from './client/pages/CatalogPage.tsx';
import { LabelCatalogPrintPage } from './client/pages/LabelCatalogPrintPage.tsx';
import { MembersPage } from './client/pages/MembersPage.tsx';
import { CirculationPage } from './client/pages/CirculationPage.tsx';
import { VisitsPage } from './client/pages/VisitsPage.tsx';
import { InventoryPage } from './client/pages/InventoryPage.tsx';
import { LiteracyPage } from './client/pages/LiteracyPage.tsx';
import { StockOpnamePage } from './client/pages/StockOpnamePage.tsx';
import { AdminDocsPage } from './client/pages/AdminDocsPage.tsx';
import { ReportsPage } from './client/pages/ReportsPage.tsx';
import { MasterDataPage } from './client/pages/MasterDataPage.tsx';
import { SettingsPage } from './client/pages/SettingsPage.tsx';
import { GuidePage } from './client/pages/GuidePage.tsx';

function SipusRoot() {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [viewMode, setViewMode] = useState<'opac' | 'auth' | 'app'>('opac');
  const [activeNav, setActiveNav] = useState<NavKey>('dashboard');
  const [pendingOpacBookId, setPendingOpacBookId] = useState<number | null>(null);
  const [libraryName, setLibraryName] = useState('Perpustakaan SMP IT Al Bashiroh Turen');
  const [logoUrl, setLogoUrl] = useState(DEFAULT_LIBRARY_LOGO_URL);

  const [googleHasToken, setGoogleHasToken] = useState(false);
  const [sheetsStatus, setSheetsStatus] = useState<SheetsStatusData>({
    connected: false,
    mode: 'none',
    requiresGoogleLogin: false,
    spreadsheetId: '',
    spreadsheetUrl: '',
    spreadsheetTitle: '',
    autoSync: false,
    lastSyncAt: '',
    pullSeq: 0,
    dirty: false,
    lastError: '',
  });
  const [syncingSheets, setSyncingSheets] = useState(false);
  const sheetsStatusRef = useRef<SheetsStatusData>(sheetsStatus);
  const syncInFlightRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const mutationTimerRef = useRef<number | null>(null);
  const lastPullSeqRef = useRef<number | null>(null);
  const wasTimedPausedRef = useRef(false);

  const applySheetsStatus = useCallback((next: SheetsStatusData) => {
    sheetsStatusRef.current = next;
    setSheetsStatus(next);
  }, []);

  const refreshProfileBranding = useCallback(() => {
    apiRequest<{ profile: { nama_perpustakaan: string; logo_data_url: string } }>('/opac/profile')
      .then((res) => {
        if (res.profile?.nama_perpustakaan) setLibraryName(res.profile.nama_perpustakaan);
        setLogoUrl(res.profile?.logo_data_url || DEFAULT_LIBRARY_LOGO_URL);
      })
      .catch(() => {});
  }, []);

  const refreshSheetsStatus = useCallback(() => {
    apiRequest<SheetsStatusData>('/sheets/status')
      .then((res) => {
        applySheetsStatus(res);
        const seq = Number(res.pullSeq || 0);
        if (lastPullSeqRef.current === null) {
          lastPullSeqRef.current = seq;
        } else if (seq > lastPullSeqRef.current) {
          lastPullSeqRef.current = seq;
          refreshProfileBranding();
          window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { fromBackgroundPull: true, pullSeq: seq } }));
        }
      })
      .catch(() => {});
  }, [applySheetsStatus, refreshProfileBranding]);

  useEffect(() => {
    initGoogleAuth();
    const unsub = subscribeGoogleAuth((st) => setGoogleHasToken(st.hasToken));
    refreshProfileBranding();

    apiRequest<{ needsSetup: boolean; user: AuthUser | null }>('/auth/status')
      .then((res) => {
        setNeedsSetup(res.needsSetup);
        if (res.user) {
          setUser(res.user);
          setViewMode('app');
        } else if (res.needsSetup) {
          setViewMode('auth');
        } else {
          setViewMode('opac');
        }
      })
      .catch(() => setViewMode('opac'))
      .finally(() => setLoading(false));

    return () => unsub();
  }, [refreshProfileBranding]);

  useEffect(() => {
    if (!user) return;
    refreshSheetsStatus();
    const onStatusChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ manualResume?: boolean; sheetsStatus?: SheetsStatusData }>)?.detail;
      if (detail?.manualResume) {
        wasTimedPausedRef.current = false;
      }
      if (detail?.sheetsStatus) {
        applySheetsStatus(detail.sheetsStatus);
        if (!detail.sheetsStatus.autoSync && mutationTimerRef.current) {
          window.clearTimeout(mutationTimerRef.current);
          mutationTimerRef.current = null;
        }
      }
      refreshSheetsStatus();
    };
    window.addEventListener('sipus:sheets-status-changed', onStatusChanged);
    return () => window.removeEventListener('sipus:sheets-status-changed', onStatusChanged);
  }, [user, applySheetsStatus, refreshSheetsStatus]);

  const runAutoTwoWaySync = useCallback(
    async (manual = false) => {
      if (!user || !ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role)) return;
      const curStatus = sheetsStatusRef.current;
      if (!curStatus.connected) return;
      if (!manual) {
        if (!curStatus.autoSync) return;
        if (curStatus.autoSyncPausedUntil && Date.parse(curStatus.autoSyncPausedUntil) > Date.now()) return;
      }
      if (curStatus.requiresGoogleLogin && !getGoogleAccessToken()) return;
      if (syncInFlightRef.current) {
        if (!manual) pendingSyncRef.current = true;
        return;
      }

      syncInFlightRef.current = true;
      if (manual) setSyncingSheets(true);
      try {
        const res = await apiRequest<{
          mode: 'push' | 'pull' | 'none';
          pushed: boolean;
          changed: boolean;
          skipped?: boolean;
          paused?: boolean;
          updatedCount: number;
          insertedCount: number;
          deletedCount?: number;
          syncedAt: string;
          pullSeq?: number;
        }>('/sheets/sync-auto', { method: 'POST', json: { manual } });

        if (res.skipped || res.paused) {
          refreshSheetsStatus();
          return;
        }

        const prevPullSeq = lastPullSeqRef.current;
        const nextPullSeq = typeof res.pullSeq === 'number' ? res.pullSeq : null;
        const pullSeqAdvanced = nextPullSeq !== null && prevPullSeq !== null && nextPullSeq > prevPullSeq;
        if (nextPullSeq !== null) {
          lastPullSeqRef.current = nextPullSeq;
        }
        refreshSheetsStatus();
        if (res.pushed && !res.changed && !pullSeqAdvanced) {
          if (manual) {
            showToast('Perubahan website terbaru otomatis terkirim ke Google Spreadsheet.');
          }
        } else if (res.changed || pullSeqAdvanced) {
          refreshProfileBranding();
          window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: res }));
          if (res.changed) {
            const delPart = res.deletedCount ? `, ${res.deletedCount} dihapus` : '';
            showToast(
              `Pembaruan otomatis dari Google Spreadsheet diterapkan (${res.updatedCount} diubah, ${res.insertedCount} baru${delPart}).`
            );
          } else if (manual) {
            showToast('Pembaruan terbaru dari Google Spreadsheet telah diselaraskan.');
          }
        } else if (manual) {
          showToast('Seluruh data SIPUS sudah selaras dengan Google Spreadsheet.', 'info');
        }
      } catch (err) {
        refreshSheetsStatus();
        if (manual) {
          showToast(err instanceof Error ? err.message : 'Gagal menyinkronkan Google Sheets.', 'error');
        }
      } finally {
        syncInFlightRef.current = false;
        if (manual) setSyncingSheets(false);
        if (pendingSyncRef.current) {
          pendingSyncRef.current = false;
          if (sheetsStatusRef.current.autoSync) {
            window.setTimeout(() => {
              void runAutoTwoWaySync(false);
            }, 50);
          }
        }
      }
    },
    [
      user,
      refreshProfileBranding,
      refreshSheetsStatus,
      showToast,
    ]
  );

  const canAutoSyncNow = Boolean(
    sheetsStatus.connected &&
      sheetsStatus.autoSync &&
      (!sheetsStatus.requiresGoogleLogin || googleHasToken)
  );

  // Immediately push/sync after every website mutation when needed (skip if server already synced or paused)
  useEffect(() => {
    if (!user || !ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role)) return;

    const onMutationCompleted = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        sheetsSync?: { synced?: boolean; background?: boolean };
        sheetsStatus?: SheetsStatusData;
      }>)?.detail;
      if (detail?.sheetsStatus) {
        applySheetsStatus(detail.sheetsStatus);
      } else {
        refreshSheetsStatus();
      }
      const curStatus = detail?.sheetsStatus || sheetsStatusRef.current;
      if (!curStatus.connected || !curStatus.autoSync) {
        if (mutationTimerRef.current) {
          window.clearTimeout(mutationTimerRef.current);
          mutationTimerRef.current = null;
        }
        return;
      }
      if (detail?.sheetsSync?.synced) return;
      if (detail?.sheetsSync?.background) {
        if (mutationTimerRef.current) window.clearTimeout(mutationTimerRef.current);
        mutationTimerRef.current = window.setTimeout(() => {
          refreshSheetsStatus();
        }, 2500);
        return;
      }
      if (curStatus.requiresGoogleLogin) {
        if (!getGoogleAccessToken()) return;
        if (mutationTimerRef.current) window.clearTimeout(mutationTimerRef.current);
        mutationTimerRef.current = window.setTimeout(() => {
          void runAutoTwoWaySync(false);
        }, 120);
        return;
      }
      if (mutationTimerRef.current) window.clearTimeout(mutationTimerRef.current);
      mutationTimerRef.current = window.setTimeout(() => {
        refreshSheetsStatus();
      }, 1500);
    };

    window.addEventListener('sipus:mutation-completed', onMutationCompleted);
    return () => {
      window.removeEventListener('sipus:mutation-completed', onMutationCompleted);
      if (mutationTimerRef.current) window.clearTimeout(mutationTimerRef.current);
    };
  }, [
    user,
    applySheetsStatus,
    refreshSheetsStatus,
    runAutoTwoWaySync,
  ]);

  // Real-time two-way auto-sync: fast status polling + fallback sync without hammering Apps Script
  useEffect(() => {
    if (!user) return;
    const isOperator = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);

    if (isOperator) {
      if (!canAutoSyncNow) return;

      void runAutoTwoWaySync(false);

      const syncIntervalMs = sheetsStatus.requiresGoogleLogin ? 5000 : 20000;
      const syncTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void runAutoTwoWaySync(false);
        }
      }, syncIntervalMs);

      const statusTimer = !sheetsStatus.requiresGoogleLogin
        ? window.setInterval(() => {
            if (document.visibilityState === 'visible') {
              refreshSheetsStatus();
            }
          }, 3000)
        : null;

      let lastFocusSyncAt = 0;
      const onFocusOrVisible = () => {
        if (document.visibilityState !== 'visible') return;
        refreshSheetsStatus();
        const now = Date.now();
        if (now - lastFocusSyncAt >= 5000) {
          lastFocusSyncAt = now;
          void runAutoTwoWaySync(false);
        }
      };
      window.addEventListener('focus', onFocusOrVisible);
      document.addEventListener('visibilitychange', onFocusOrVisible);

      return () => {
        window.clearInterval(syncTimer);
        if (statusTimer) window.clearInterval(statusTimer);
        window.removeEventListener('focus', onFocusOrVisible);
        document.removeEventListener('visibilitychange', onFocusOrVisible);
      };
    }

    // Read-only roles (e.g. Kepala Sekolah): watch pullSeq status from server background sync
    if (!sheetsStatus.connected || !sheetsStatus.autoSync || sheetsStatus.requiresGoogleLogin) return;
    const statusTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshSheetsStatus();
      }
    }, 3000);
    return () => window.clearInterval(statusTimer);
  }, [
    user,
    canAutoSyncNow,
    sheetsStatus.connected,
    sheetsStatus.autoSync,
    sheetsStatus.requiresGoogleLogin,
    runAutoTwoWaySync,
    refreshSheetsStatus,
  ]);

  // Watch timed auto-sync pause expiration so it resumes & syncs automatically as soon as the timer finishes
  useEffect(() => {
    if (!user || !sheetsStatus.connected) return;
    if (!sheetsStatus.autoSync && sheetsStatus.autoSyncPausedUntil) {
      wasTimedPausedRef.current = true;
      const remainingSecs = Number(sheetsStatus.autoSyncPauseRemainingSeconds || 0);
      const targetMs = Date.parse(sheetsStatus.autoSyncPausedUntil);
      const delayMs =
        Number.isFinite(remainingSecs) && remainingSecs > 0
          ? remainingSecs * 1000 + 400
          : Number.isFinite(targetMs)
          ? Math.max(400, targetMs - Date.now() + 400)
          : 5000;
      const expiryTimer = window.setTimeout(() => {
        refreshSheetsStatus();
      }, delayMs);
      const pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          refreshSheetsStatus();
        }
      }, 5000);
      return () => {
        window.clearTimeout(expiryTimer);
        window.clearInterval(pollTimer);
      };
    }

    if (wasTimedPausedRef.current && sheetsStatus.autoSync) {
      wasTimedPausedRef.current = false;
      showToast('Durasi jeda Auto-Sync berakhir — sinkronisasi otomatis ke Google Spreadsheet kembali aktif.');
    }
  }, [
    user,
    sheetsStatus.connected,
    sheetsStatus.autoSync,
    sheetsStatus.autoSyncPausedUntil,
    sheetsStatus.autoSyncPauseRemainingSeconds,
    refreshSheetsStatus,
    showToast,
  ]);

  const handleQuickGoogleSignIn = async () => {
    try {
      const res = await signInWithGoogleSheets();
      showToast(`Sesi Google ${res.email || ''} aktif — sinkronisasi otomatis berjalan.`);
      await runAutoTwoWaySync(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal masuk ke Google Sheets.', 'error');
    }
  };

  const handleAuthSuccess = (loggedInUser: AuthUser) => {
    setNeedsSetup(false);
    setUser(loggedInUser);
    setActiveNav('dashboard');
    setViewMode('app');
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setInMemoryAuthToken(null);
    setUser(null);
    setViewMode('opac');
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center text-sm text-slate-500">
        Memuat Sistem Informasi Perpustakaan (SIPUS)...
      </div>
    );
  }

  if (viewMode === 'auth') {
    return (
      <AuthPage
        needsSetup={needsSetup}
        logoUrl={logoUrl}
        onSuccess={handleAuthSuccess}
        onBackToOpac={() => setViewMode('opac')}
      />
    );
  }

  if (viewMode === 'opac' || !user) {
    return (
      <OpacPage
        onRequestLogin={() => setViewMode('auth')}
        onStaffLoginSuccess={(loggedInUser, openBookId) => {
          setNeedsSetup(false);
          setUser(loggedInUser);
          setPendingOpacBookId(openBookId ?? null);
          setActiveNav('opac');
          setViewMode('app');
        }}
      />
    );
  }

  const canSyncSheets = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);

  return (
    <Layout
      user={user}
      libraryName={libraryName}
      logoUrl={logoUrl}
      activeNav={activeNav}
      onSelectNav={setActiveNav}
      onLogout={handleLogout}
      sheetsConnected={canSyncSheets && sheetsStatus.connected}
      sheetsAutoSync={sheetsStatus.autoSync}
      sheetsRequiresGoogleLogin={Boolean(sheetsStatus.requiresGoogleLogin)}
      sheetsDirty={Boolean(sheetsStatus.dirty)}
      sheetsTitle={sheetsStatus.spreadsheetTitle}
      sheetsLastError={sheetsStatus.lastError || ''}
      googleHasToken={googleHasToken}
      syncingSheets={syncingSheets}
      onQuickGoogleSignIn={handleQuickGoogleSignIn}
      onQuickPullSync={() => void runAutoTwoWaySync(true)}
      onOpenSheetsSettings={() => setActiveNav('settings')}
    >
      {activeNav === 'dashboard' && <DashboardPage user={user} onNavigate={setActiveNav} />}
      {activeNav === 'catalog' && <CatalogPage user={user} />}
      {activeNav === 'printLabelsCatalog' && <LabelCatalogPrintPage />}
      {activeNav === 'members' && <MembersPage user={user} />}
      {activeNav === 'circulation' && <CirculationPage />}
      {activeNav === 'visits' && <VisitsPage />}
      {activeNav === 'inventory' && <InventoryPage />}
      {activeNav === 'literacy' && <LiteracyPage />}
      {activeNav === 'stockOpname' && <StockOpnamePage user={user} />}
      {activeNav === 'adminDocs' && <AdminDocsPage user={user} />}
      {activeNav === 'reports' && <ReportsPage user={user} />}
      {activeNav === 'masterData' && <MasterDataPage user={user} />}
      {activeNav === 'settings' && (
        <SettingsPage user={user} onSettingsChanged={refreshProfileBranding} />
      )}
      {activeNav === 'opac' && (
        <OpacPage
          isEmbedded
          user={user}
          initialOpenBookId={pendingOpacBookId}
          onInitialBookHandled={() => setPendingOpacBookId(null)}
        />
      )}
      {activeNav === 'guide' && <GuidePage />}
    </Layout>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <SipusRoot />
    </ToastProvider>
  );
}
