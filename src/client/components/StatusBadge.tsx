import React from 'react';
import { CheckCircle2, Clock, AlertTriangle, XCircle, BookOpen, ShieldAlert } from 'lucide-react';

const STATUS_MAP: Record<
  string,
  { label: string; colorClass: string; Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }
> = {
  TERSEDIA: { label: 'Tersedia', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  AKTIF: { label: 'Aktif', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  BAIK: { label: 'Baik', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  KEMBALI: { label: 'Kembali', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  SELESAI: { label: 'Selesai', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  VALID: { label: 'Valid', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  DISAHKAN: { label: 'Disahkan', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  DISETUJUI: { label: 'Disetujui', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  SESUAI: { label: 'Sesuai', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  SELESAI_GANTI: { label: 'Selesai Diganti', colorClass: 'text-emerald-700', Icon: CheckCircle2 },

  DIPINJAM: { label: 'Dipinjam', colorClass: 'text-amber-700', Icon: BookOpen },
  MENUNGGU: { label: 'Menunggu', colorClass: 'text-amber-700', Icon: Clock },
  BERJALAN: { label: 'Berjalan', colorClass: 'text-amber-700', Icon: Clock },
  DIAJUKAN: { label: 'Diajukan', colorClass: 'text-amber-700', Icon: Clock },
  PROSES: { label: 'Dalam Proses', colorClass: 'text-amber-700', Icon: Clock },
  PERBAIKAN: { label: 'Perbaikan', colorClass: 'text-amber-700', Icon: AlertTriangle },
  PERLU_PERBAIKAN: { label: 'Perlu Perbaikan', colorClass: 'text-amber-700', Icon: AlertTriangle },
  RUSAK_RINGAN: { label: 'Rusak Ringan', colorClass: 'text-amber-700', Icon: AlertTriangle },
  TERSEDIA_DIAMBIL: { label: 'Siap Diambil', colorClass: 'text-emerald-700', Icon: CheckCircle2 },

  TERLAMBAT: { label: 'Terlambat', colorClass: 'text-red-700', Icon: AlertTriangle },
  RUSAK: { label: 'Rusak', colorClass: 'text-red-700', Icon: XCircle },
  RUSAK_BERAT: { label: 'Rusak Berat', colorClass: 'text-red-700', Icon: XCircle },
  HILANG: { label: 'Hilang', colorClass: 'text-red-700', Icon: ShieldAlert },
  TIDAK_DITEMUKAN: { label: 'Tidak Ditemukan', colorClass: 'text-red-700', Icon: XCircle },
  NONAKTIF: { label: 'Nonaktif', colorClass: 'text-slate-500', Icon: XCircle },
  LULUS_PINDAH: { label: 'Lulus / Pindah', colorClass: 'text-slate-500', Icon: XCircle },
  PERLU_REVISI: { label: 'Perlu Revisi', colorClass: 'text-red-700', Icon: AlertTriangle },
  DIBATALKAN: { label: 'Dibatalkan', colorClass: 'text-slate-500', Icon: XCircle },
};

export function StatusText({ status, customLabel }: { status: string; customLabel?: string }) {
  const cfg = STATUS_MAP[status] || {
    label: status,
    colorClass: 'text-slate-700',
    Icon: Clock,
  };
  const Icon = cfg.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${cfg.colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden={true} />
      <span>{customLabel || cfg.label}</span>
    </span>
  );
}
