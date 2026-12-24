import React, { useEffect, useState } from 'react';
import { Save, Download, RotateCcw, UserPlus, Database, Shield, Trash2 } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser, LibrarySettingsMap, StaffRole } from '../../shared/types.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { ROLE_LABELS, ROLE_PERMISSIONS } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { SheetsSyncPanel } from '../components/SheetsSyncPanel.tsx';
import { useToast } from '../components/ToastContext.tsx';

interface UserRow {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role: StaffRole;
  is_active: number;
  last_login_at: string | null;
}

interface BackupRow {
  id: number;
  filename: string;
  backup_type: string;
  size_bytes: number;
  checksum_sha256: string;
  created_by: string;
  created_at: string;
}

interface AuditRow {
  id: number;
  timestamp: string;
  username: string;
  user_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  detail_json: string;
}

export function SettingsPage({ user, onSettingsChanged }: { user: AuthUser; onSettingsChanged: () => void }) {
  const { showToast } = useToast();
  const isSuperAdmin = ROLE_PERMISSIONS.canManageSystem(user.role);
  const canEditProfile = ROLE_PERMISSIONS.canManagePolicy(user.role);

  const [tab, setTab] = useState<'profile' | 'sheets' | 'users' | 'backup' | 'audit'>(
    user.role === 'KEPALA_SEKOLAH' ? 'audit' : 'profile'
  );

  const [settings, setSettings] = useState<Partial<LibrarySettingsMap>>({});
  const [users, setUsers] = useState<UserRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [demoStatus, setDemoStatus] = useState<{ hasDemo: boolean; counts: { titles: number; members: number; loans: number } } | null>(null);

  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [purgeDemoConfirm, setPurgeDemoConfirm] = useState(false);

  const [newUser, setNewUser] = useState({
    username: '',
    full_name: '',
    email: '',
    role: 'PETUGAS' as StaffRole,
    password: '',
  });

  const loadAll = () => {
    apiRequest<{ settings: LibrarySettingsMap }>('/settings').then((res) => setSettings(res.settings));
    apiRequest<{ hasDemo: boolean; counts: { titles: number; members: number; loans: number } }>('/system/demo-status')
      .then((res) => setDemoStatus(res))
      .catch(() => {});

    if (isSuperAdmin) {
      apiRequest<{ users: UserRow[] }>('/users').then((res) => setUsers(res.users));
    }
    if (canEditProfile) {
      apiRequest<{ backups: BackupRow[] }>('/backups').then((res) => setBackups(res.backups));
    }
    apiRequest<{ logs: AuditRow[] }>('/audit-logs?limit=100').then((res) => setLogs(res.logs));
  };

  useEffect(() => {
    loadAll();
    const onDataUpdated = () => loadAll();
    window.addEventListener('sipus:data-updated', onDataUpdated);
    return () => window.removeEventListener('sipus:data-updated', onDataUpdated);
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/settings', { method: 'PUT', json: { settings } });
      showToast('Pengaturan perpustakaan berhasil disimpan.');
      onSettingsChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.', 'error');
    }
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 400_000) {
      showToast('Ukuran file logo maksimal 400 KB.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setSettings((s) => ({ ...s, logo_data_url: String(reader.result || '') }));
    };
    reader.readAsDataURL(file);
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/users', { method: 'POST', json: newUser });
      showToast(`Akun ${newUser.username} berhasil dibuat.`);
      setNewUser({ username: '', full_name: '', email: '', role: 'PETUGAS', password: '' });
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat pengguna.', 'error');
    }
  };

  const toggleUserActive = async (u: UserRow) => {
    try {
      await apiRequest(`/users/${u.id}`, { method: 'PATCH', json: { is_active: u.is_active ? 0 : 1 } });
      showToast(`Status akun ${u.username} diperbarui.`);
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memperbarui akun.', 'error');
    }
  };

  const handleCreateBackup = async () => {
    try {
      await apiRequest('/backups', { method: 'POST' });
      showToast('Snapshot backup terverifikasi SHA-256 berhasil dibuat.');
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat backup.', 'error');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    try {
      await apiRequest(`/backups/${encodeURIComponent(restoreTarget)}/restore`, {
        method: 'POST',
        json: { confirm: 'PULIHKAN' },
      });
      showToast('Pemulihan database dari backup selesai. Halaman memuat ulang data terbaru.');
      setRestoreTarget(null);
      loadAll();
      onSettingsChanged();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memulihkan backup.', 'error');
    }
  };

  const handleSeedDemo = async () => {
    try {
      await apiRequest('/system/demo-seed', { method: 'POST' });
      showToast('Data contoh berlabel [DEMO] berhasil dimuat.');
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memuat data DEMO.', 'error');
    }
  };

  const handlePurgeDemo = async () => {
    try {
      await apiRequest('/system/demo-purge', { method: 'DELETE', json: { confirm: 'HAPUS_DEMO' } });
      showToast('Seluruh data berlabel [DEMO] berhasil dihapus.');
      setPurgeDemoConfirm(false);
      loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus data DEMO.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {canEditProfile && (
          <button
            type="button"
            onClick={() => setTab('profile')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'profile' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Identitas & Kebijakan
          </button>
        )}
        {canEditProfile && (
          <button
            type="button"
            onClick={() => setTab('sheets')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'sheets' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Sinkronisasi Spreadsheet
          </button>
        )}
        {isSuperAdmin && (
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'users' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Manajemen Akun & RBAC
          </button>
        )}
        {canEditProfile && (
          <button
            type="button"
            onClick={() => setTab('backup')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'backup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Backup, Restore & Data DEMO
          </button>
        )}
        <button
          type="button"
          onClick={() => setTab('audit')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
            tab === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Audit Log Sistem
        </button>
      </div>

      {tab === 'sheets' && canEditProfile && (
        <SheetsSyncPanel
          user={user}
          libraryName={settings.nama_perpustakaan}
          onDataUpdated={() => {
            loadAll();
            onSettingsChanged();
          }}
        />
      )}

      {tab === 'profile' && canEditProfile && (
        <form onSubmit={handleSaveSettings} className="rounded-xl bg-white border border-slate-200 p-6 space-y-5 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Identitas, Kebijakan & Format Penomoran</h2>
              <p className="text-slate-500 mt-0.5">
                Seluruh nilai asumsi awal dapat diubah di sini sesuai SK pengesahan kepala sekolah.
              </p>
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Simpan Perubahan</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Nama Perpustakaan</label>
              <input
                value={settings.nama_perpustakaan || ''}
                onChange={(e) => setSettings({ ...settings, nama_perpustakaan: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Nama Sekolah</label>
              <input
                value={settings.nama_sekolah || ''}
                onChange={(e) => setSettings({ ...settings, nama_sekolah: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Kepala Sekolah</label>
              <input
                value={settings.kepala_sekolah || ''}
                onChange={(e) => setSettings({ ...settings, kepala_sekolah: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Kepala Perpustakaan</label>
              <input
                value={settings.kepala_perpustakaan || ''}
                onChange={(e) => setSettings({ ...settings, kepala_perpustakaan: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Jam Layanan</label>
              <input
                value={settings.jam_layanan || ''}
                onChange={(e) => setSettings({ ...settings, jam_layanan: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Logo Perpustakaan (PNG/JPG maks 400KB)</label>
              <div className="flex items-center gap-3">
                <img
                  src={settings.logo_data_url || DEFAULT_LIBRARY_LOGO_URL}
                  alt="Logo Perpustakaan Aktif"
                  className="w-12 h-12 rounded-lg object-contain bg-white border border-slate-200 p-1 shrink-0"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogoUpload} className="w-full text-xs" />
                  {settings.logo_data_url && settings.logo_data_url !== DEFAULT_LIBRARY_LOGO_URL && (
                    <button
                      type="button"
                      onClick={() => setSettings((s) => ({ ...s, logo_data_url: '' }))}
                      className="text-[11px] font-medium text-emerald-700 hover:underline"
                    >
                      Gunakan logo resmi default
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Alamat Lengkap</label>
              <input
                value={settings.alamat || ''}
                onChange={(e) => setSettings({ ...settings, alamat: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Format Nomor Induk</label>
              <input
                value={settings.format_nomor_induk || ''}
                onChange={(e) => setSettings({ ...settings, format_nomor_induk: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Format Nomor Anggota</label>
              <input
                value={settings.format_nomor_anggota || ''}
                onChange={(e) => setSettings({ ...settings, format_nomor_anggota: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Antrean Reservasi Aktif</label>
              <select
                value={settings.reservasi_aktif || '1'}
                onChange={(e) => setSettings({ ...settings, reservasi_aktif: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="1">Aktif (Antrean mengunci perpanjangan)</option>
                <option value="0">Nonaktif</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Kebijakan Denda Keterlambatan</label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={settings.denda_aktif || '0'}
                  onChange={(e) => setSettings({ ...settings, denda_aktif: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="0">Tidak Diberlakukan (Pembinaan)</option>
                  <option value="1">Diberlakukan</option>
                </select>
                <input
                  type="number"
                  min="0"
                  placeholder="Rp/hari"
                  value={settings.denda_per_hari || '0'}
                  onChange={(e) => setSettings({ ...settings, denda_per_hari: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
            </div>
            <div className="md:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Tata Tertib Pemustaka (ditampilkan di OPAC)</label>
              <textarea
                rows={5}
                value={settings.tata_tertib || ''}
                onChange={(e) => setSettings({ ...settings, tata_tertib: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
          </div>
        </form>
      )}

      {tab === 'users' && isSuperAdmin && (
        <div className="space-y-6">
          <form onSubmit={handleCreateUser} className="rounded-xl bg-white border border-slate-200 p-5 space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-emerald-700" />
              <h3 className="text-sm font-bold text-slate-900">Tambah Akun Pengelola (RBAC)</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              <input
                required
                placeholder="Username (huruf kecil)"
                value={newUser.username}
                onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                required
                placeholder="Nama Lengkap"
                value={newUser.full_name}
                onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <select
                value={newUser.role}
                onChange={(e) => setNewUser({ ...newUser, role: e.target.value as StaffRole })}
                className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="PETUGAS">Petugas Layanan</option>
                <option value="KEPALA_PERPUSTAKAAN">Kepala Perpustakaan</option>
                <option value="KEPALA_SEKOLAH">Kepala Sekolah (Baca Laporan)</option>
                <option value="SUPER_ADMIN">Super Admin</option>
              </select>
              <input
                required
                type="password"
                placeholder="Sandi (min 8 kar, huruf+angka)"
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <button type="submit" className="px-4 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 font-medium">
                Buat Akun
              </button>
            </div>
          </form>

          <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Username</th>
                  <th className="px-4 py-3 font-medium">Nama Lengkap</th>
                  <th className="px-4 py-3 font-medium">Peran</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-4 py-3 font-mono font-semibold">{u.username}</td>
                    <td className="px-4 py-3">{u.full_name}</td>
                    <td className="px-4 py-3">{ROLE_LABELS[u.role]}</td>
                    <td className="px-4 py-3">
                      <StatusText status={u.is_active ? 'AKTIF' : 'NONAKTIF'} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {u.id !== user.id && (
                        <button
                          type="button"
                          onClick={() => toggleUserActive(u)}
                          className="text-emerald-700 hover:underline font-medium"
                        >
                          {u.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'backup' && canEditProfile && (
        <div className="space-y-6">
          {/* DEMO Data Manager */}
          {isSuperAdmin && (
            <div className="rounded-xl bg-white border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Pengelolaan Data Contoh [DEMO]</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {demoStatus?.hasDemo
                    ? `Terdeteksi data [DEMO]: ${demoStatus.counts.titles} judul, ${demoStatus.counts.members} anggota, ${demoStatus.counts.loans} transaksi.`
                    : 'Tidak ada data [DEMO] di database produksi saat ini.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!demoStatus?.hasDemo ? (
                  <button
                    type="button"
                    onClick={handleSeedDemo}
                    className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>Muat Data DEMO</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPurgeDemoConfirm(true)}
                    className="px-4 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus Semua Data DEMO</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Backups */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Cadangan Database & Pemulihan (SOP-09)</h3>
                <p className="text-xs text-slate-500">
                  Cadangan otomatis berjalan terjadwal setiap {settings.backup_interval_hours || 24} jam dan terverifikasi checksum SHA-256.
                </p>
              </div>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={handleCreateBackup}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
                >
                  Buat Backup Sekarang
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-3 font-medium">Waktu</th>
                    <th className="px-4 py-3 font-medium">Nama File Backup</th>
                    <th className="px-4 py-3 font-medium">Jenis</th>
                    <th className="px-4 py-3 font-medium">Checksum SHA-256</th>
                    <th className="px-4 py-3 font-medium text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {backups.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        Belum ada snapshot backup tersimpan.
                      </td>
                    </tr>
                  ) : (
                    backups.map((b) => (
                      <tr key={b.id}>
                        <td className="px-4 py-3 font-mono">{b.created_at}</td>
                        <td className="px-4 py-3 font-mono text-slate-900">{b.filename}</td>
                        <td className="px-4 py-3">{b.backup_type}</td>
                        <td className="px-4 py-3 font-mono text-slate-500">{b.checksum_sha256.slice(0, 16)}…</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-3">
                          {isSuperAdmin && (
                            <>
                              <a
                                href={`/api/backups/${encodeURIComponent(b.filename)}/download`}
                                className="text-slate-700 hover:underline inline-flex items-center gap-1"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Unduh</span>
                              </a>
                              <button
                                type="button"
                                onClick={() => setRestoreTarget(b.filename)}
                                className="text-amber-700 hover:underline inline-flex items-center gap-1 font-medium"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Pulihkan</span>
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm font-bold text-slate-900">Jejak Audit Aktivitas Sistem (100 Terbaru)</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Waktu</th>
                  <th className="px-4 py-2.5 font-medium">Pengguna & Peran</th>
                  <th className="px-4 py-2.5 font-medium">Aksi</th>
                  <th className="px-4 py-2.5 font-medium">Entitas</th>
                  <th className="px-4 py-2.5 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">{l.timestamp}</td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{l.username}</span>{' '}
                      <span className="text-slate-500">({l.user_role})</span>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-slate-800">{l.action}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {l.entity_type} {l.entity_id ? `#${l.entity_id}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 max-w-xs truncate">
                      {l.detail_json}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(restoreTarget)}
        title="Pulihkan Database dari Backup?"
        description={`Sistem akan membuat cadangan pengaman PRA_RESTORE terlebih dahulu, lalu memulihkan seluruh data operasional dari file "${restoreTarget}".`}
        confirmLabel="Pulihkan Sekarang"
        destructive
        onConfirm={handleConfirmRestore}
        onCancel={() => setRestoreTarget(null)}
      />

      <ConfirmModal
        open={purgeDemoConfirm}
        title="Hapus Seluruh Data [DEMO]?"
        description="Hanya baris berlabel [DEMO] yang akan dihapus secara permanen. Data produksi yang Anda masukkan manual tidak akan terpengaruh."
        confirmLabel="Hapus Data DEMO"
        destructive
        onConfirm={handlePurgeDemo}
        onCancel={() => setPurgeDemoConfirm(false)}
      />
    </div>
  );
}
