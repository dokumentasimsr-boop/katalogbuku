import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { apiRequest, setInMemoryAuthToken } from '../api.ts';
import type { AuthUser } from '../../shared/types.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { useToast } from '../components/ToastContext.tsx';

interface AuthPageProps {
  needsSetup: boolean;
  logoUrl?: string;
  onSuccess: (user: AuthUser) => void;
  onBackToOpac: () => void;
}

export function AuthPage({ needsSetup, logoUrl, onSuccess, onBackToOpac }: AuthPageProps) {
  const { showToast } = useToast();
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (needsSetup) {
      if (password !== confirmPassword) {
        setErrorMsg('Konfirmasi kata sandi tidak cocok.');
        return;
      }
      setLoading(true);
      try {
        const res = await apiRequest<{ user: AuthUser; token: string }>('/auth/setup', {
          method: 'POST',
          json: { username, full_name: fullName, email, password },
        });
        setInMemoryAuthToken(res.token);
        showToast('Akun Super Admin awal berhasil dibuat. Selamat datang di SIPUS.');
        onSuccess(res.user);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal membuat akun awal.');
      } finally {
        setLoading(false);
      }
    } else {
      setLoading(true);
      try {
        const res = await apiRequest<{ user: AuthUser; token: string }>('/auth/login', {
          method: 'POST',
          json: { username, password },
        });
        setInMemoryAuthToken(res.token);
        showToast(`Selamat datang, ${res.user.full_name}.`);
        onSuccess(res.user);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Gagal masuk ke sistem.');
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        <button
          type="button"
          onClick={onBackToOpac}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Kembali ke Katalog Publik (OPAC)</span>
        </button>

        <div className="rounded-xl bg-white border border-slate-200 p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3.5 mb-5">
            <img
              src={logoUrl || DEFAULT_LIBRARY_LOGO_URL}
              alt="Logo Perpustakaan SMP IT Al Bashiroh Turen"
              className="w-14 h-14 rounded-xl object-contain bg-white border border-slate-200 p-1 shrink-0 shadow-sm"
            />
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                {needsSetup ? 'Setup Awal Super Admin' : 'Masuk Panel Pengelola SIPUS'}
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Perpustakaan SMP IT Al Bashiroh Turen
              </p>
            </div>
          </div>

          {needsSetup && (
            <div className="mb-5 rounded-lg bg-emerald-50/70 border border-emerald-200 p-3.5 text-xs text-emerald-900 leading-relaxed flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                Sistem belum memiliki akun pengelola. Buat akun <strong>Super Admin</strong> pertama Anda di sini (tidak ada kata sandi bawaan/hardcoded demi keamanan).
              </span>
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-800">
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="auth-username" className="block text-xs font-medium text-slate-700 mb-1">
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={needsSetup ? 'contoh: admin.perpus' : 'Masukkan username'}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            {needsSetup && (
              <>
                <div>
                  <label htmlFor="auth-fullname" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Lengkap
                  </label>
                  <input
                    id="auth-fullname"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nama lengkap pengelola"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email Sekolah (Opsional)
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="perpus@sekolah.sch.id"
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1">
                Kata Sandi
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPwd ? 'text' : 'password'}
                  required
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={needsSetup ? 'Min. 8 karakter (huruf + angka)' : 'Masukkan kata sandi'}
                  className="w-full pl-3.5 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  aria-label={showPwd ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                >
                  {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {needsSetup && (
              <div>
                <label htmlFor="auth-confirm-password" className="block text-xs font-medium text-slate-700 mb-1">
                  Ulangi Kata Sandi
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPwd ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Ketik ulang kata sandi"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-60"
            >
              {loading ? 'Memproses...' : needsSetup ? 'Buat Akun Super Admin & Masuk' : 'Masuk ke SIPUS'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
