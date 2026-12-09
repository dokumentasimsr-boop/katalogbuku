import React, { useState } from 'react';
import {
  LayoutDashboard,
  BookOpen,
  Users,
  ArrowLeftRight,
  Footprints,
  Package,
  Sparkles,
  FileText,
  BarChart3,
  Database,
  Settings,
  Globe,
  HelpCircle,
  LogOut,
  Menu,
  X,
  FileSpreadsheet,
  RefreshCw,
  ClipboardCheck,
  Tag,
} from 'lucide-react';
import type { AuthUser } from '../../shared/types.ts';
import { ROLE_LABELS, ROLE_PERMISSIONS } from '../../shared/types.ts';

export type NavKey =
  | 'dashboard'
  | 'catalog'
  | 'printLabelsCatalog'
  | 'members'
  | 'circulation'
  | 'visits'
  | 'inventory'
  | 'literacy'
  | 'stockOpname'
  | 'adminDocs'
  | 'reports'
  | 'masterData'
  | 'settings'
  | 'opac'
  | 'guide';

interface LayoutProps {
  user: AuthUser;
  libraryName: string;
  logoUrl?: string;
  activeNav: NavKey;
  onSelectNav: (nav: NavKey) => void;
  onLogout: () => void;
  sheetsConnected?: boolean;
  sheetsAutoSync?: boolean;
  sheetsRequiresGoogleLogin?: boolean;
  sheetsDirty?: boolean;
  sheetsTitle?: string;
  sheetsLastError?: string;
  googleHasToken?: boolean;
  syncingSheets?: boolean;
  onQuickGoogleSignIn?: () => void;
  onQuickPullSync?: () => void;
  onOpenSheetsSettings?: () => void;
  children: React.ReactNode;
}

interface NavItem {
  key: NavKey;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  visible: (role: AuthUser['role']) => boolean;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard, visible: () => true },
  {
    key: 'circulation',
    label: 'Sirkulasi',
    Icon: ArrowLeftRight,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'catalog',
    label: 'Katalog & Koleksi',
    Icon: BookOpen,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'printLabelsCatalog',
    label: 'Label & Kartu Katalog',
    Icon: Tag,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r) || r === 'KEPALA_SEKOLAH',
  },
  {
    key: 'members',
    label: 'Anggota',
    Icon: Users,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'visits',
    label: 'Kunjungan',
    Icon: Footprints,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'inventory',
    label: 'Inventaris Sarana',
    Icon: Package,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'literacy',
    label: 'Literasi & Survei',
    Icon: Sparkles,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r),
  },
  {
    key: 'stockOpname',
    label: 'Stock Opname',
    Icon: ClipboardCheck,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r) || r === 'KEPALA_SEKOLAH',
  },
  {
    key: 'adminDocs',
    label: 'Administrasi & SOP',
    Icon: FileText,
    visible: (r) => ROLE_PERMISSIONS.canOperateCatalogAndCirculation(r) || r === 'KEPALA_SEKOLAH',
  },
  { key: 'reports', label: 'Laporan & Validasi', Icon: BarChart3, visible: () => true },
  {
    key: 'masterData',
    label: 'Master Data',
    Icon: Database,
    visible: (r) => ROLE_PERMISSIONS.canManagePolicy(r) || r === 'PETUGAS',
  },
  {
    key: 'settings',
    label: 'Pengaturan & Audit',
    Icon: Settings,
    visible: (r) => ROLE_PERMISSIONS.canManagePolicy(r) || r === 'KEPALA_SEKOLAH',
  },
  { key: 'opac', label: 'Katalog Publik (OPAC)', Icon: Globe, visible: () => true },
  { key: 'guide', label: 'Dokumentasi & ERD', Icon: HelpCircle, visible: () => true },
];

export function Layout({
  user,
  libraryName,
  logoUrl,
  activeNav,
  onSelectNav,
  onLogout,
  sheetsConnected = false,
  sheetsAutoSync = false,
  sheetsRequiresGoogleLogin = false,
  sheetsDirty = false,
  sheetsTitle = '',
  sheetsLastError = '',
  googleHasToken = false,
  syncingSheets = false,
  onQuickGoogleSignIn,
  onQuickPullSync,
  onOpenSheetsSettings,
  children,
}: LayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const visibleItems = NAV_ITEMS.filter((item) => item.visible(user.role));
  const currentLabel = NAV_ITEMS.find((i) => i.key === activeNav)?.label || 'Dashboard';

  const SidebarContent = () => (
    <div className="flex flex-col h-full bg-[#0F241D] text-slate-100">
      <div className="flex items-center justify-between gap-3 px-5 py-5 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt="Logo Perpustakaan"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg object-cover bg-white shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-lg bg-emerald-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
              SB
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-white truncate">SIPUS</div>
            <div className="text-xs text-emerald-200/80 truncate">{libraryName}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden text-slate-300 hover:text-white p-1"
          aria-label="Tutup menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Menu utama" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {visibleItems.map((item) => {
          const Icon = item.Icon;
          const active = activeNav === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onSelectNav(item.key);
                setMobileOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left ${
                active
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="px-4 py-4 border-t border-white/10">
        <div className="text-xs font-medium text-white truncate">{user.full_name}</div>
        <div className="text-xs text-emerald-200/80 truncate mt-0.5">{ROLE_LABELS[user.role]}</div>
        <button
          type="button"
          onClick={onLogout}
          className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 bg-white/10 hover:bg-white/15 rounded-lg transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Keluar Sesi</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex print:block bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen no-print">
        <SidebarContent />
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex no-print">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <div className="relative w-64 max-w-[80vw] h-full z-50">
            <SidebarContent />
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 print:block">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Buka menu navigasi"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">SIPUS</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="text-base font-semibold text-slate-900 truncate">{currentLabel}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {sheetsConnected && sheetsRequiresGoogleLogin && !googleHasToken && onQuickGoogleSignIn && (
              <button
                type="button"
                onClick={onQuickGoogleSignIn}
                title={`Aktifkan sesi Google untuk sinkronisasi otomatis ke ${sheetsTitle || 'Google Spreadsheet'}`}
                className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Aktifkan Google Sheets</span>
              </button>
            )}
            {sheetsConnected && (!sheetsRequiresGoogleLogin || googleHasToken) && onQuickPullSync && (
              <button
                type="button"
                onClick={onQuickPullSync}
                disabled={syncingSheets}
                title={`Sinkronisasi otomatis 2 arah ke ${sheetsTitle || 'Google Spreadsheet'} aktif`}
                className="px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncingSheets ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>
                  {syncingSheets
                    ? 'Menyinkronkan...'
                    : sheetsAutoSync
                    ? 'Auto-Sync Sheet Aktif'
                    : 'Sinkronkan Sheet'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onSelectNav('opac')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Lihat OPAC Publik
            </button>
          </div>
        </header>

        {sheetsConnected && sheetsLastError && (!sheetsRequiresGoogleLogin || googleHasToken) && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs no-print">
            <div className="text-red-900">
              <span className="font-semibold">Gangguan Sinkronisasi 2 Arah Google Sheets:</span>{' '}
              <span>{sheetsLastError}</span>
            </div>
            {onOpenSheetsSettings && (
              <button
                type="button"
                onClick={onOpenSheetsSettings}
                className="px-3.5 py-1.5 bg-red-700 text-white font-medium rounded-lg hover:bg-red-800 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                Periksa Pengaturan Sheets
              </button>
            )}
          </div>
        )}

        {sheetsConnected && sheetsRequiresGoogleLogin && !googleHasToken && onQuickGoogleSignIn && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs no-print">
            <div className="text-amber-900">
              <span className="font-semibold">Sinkronisasi Otomatis Google Sheets Menunggu Sesi Google:</span>{' '}
              <span>
                {sheetsDirty
                  ? `Terdapat data terbaru yang diinput di website untuk "${sheetsTitle || 'Spreadsheet SIPUS'}". Klik tombol di samping agar otomatis terkirim dan sinkron real-time.`
                  : `Klik tombol di samping sekali pada tab ini agar input website & edit di "${sheetsTitle || 'Spreadsheet SIPUS'}" sinkron otomatis 2 arah.`}
              </span>
            </div>
            <button
              type="button"
              onClick={onQuickGoogleSignIn}
              className="px-3.5 py-1.5 bg-amber-700 text-white font-medium rounded-lg hover:bg-amber-800 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
            >
              Aktifkan Sinkronisasi Otomatis
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
