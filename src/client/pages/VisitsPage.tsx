import React, { useEffect, useState } from 'react';
import { Footprints, Users } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { sortSchoolClasses, type SchoolClass } from '../../shared/types.ts';
import { useToast } from '../components/ToastContext.tsx';

interface VisitRow {
  id: number;
  visit_date: string;
  visit_time: string;
  visit_type: 'INDIVIDU' | 'ROMBONGAN';
  member_number_snapshot: string;
  visitor_name: string;
  class_name_snapshot: string;
  group_count: number;
  purpose: string;
  recorded_by: string;
}

export function VisitsPage() {
  const { showToast } = useToast();
  const [visits, setVisits] = useState<VisitRow[]>([]);
  const [dailyRecap, setDailyRecap] = useState<Array<{ visit_date: string; entries: number; total_visitors: number }>>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [loading, setLoading] = useState(true);

  const [visitType, setVisitType] = useState<'INDIVIDU' | 'ROMBONGAN'>('INDIVIDU');
  const [memberNumber, setMemberNumber] = useState('');
  const [visitorName, setVisitorName] = useState('');
  const [guestGender, setGuestGender] = useState<'' | 'L' | 'P'>('');
  const [classId, setClassId] = useState('');
  const [groupCount, setGroupCount] = useState('25');
  const [purpose, setPurpose] = useState('Membaca & Mencari Referensi');

  const loadVisits = () => {
    setLoading(true);
    Promise.all([
      apiRequest<{ items: VisitRow[]; dailyRecap: Array<{ visit_date: string; entries: number; total_visitors: number }> }>('/visits'),
      apiRequest<{ classes: SchoolClass[] }>('/master/all'),
    ])
      .then(([v, m]) => {
        const sortedClasses = sortSchoolClasses(m.classes);
        setVisits(v.items);
        setDailyRecap(v.dailyRecap);
        setClasses(sortedClasses);
        if (!classId && sortedClasses[0]) setClassId(String(sortedClasses[0].id));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadVisits();
    const onUpdated = () => loadVisits();
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const handleRecordVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/visits', {
        method: 'POST',
        json: {
          visit_type: visitType,
          member_number: visitType === 'INDIVIDU' ? memberNumber.trim() : '',
          visitor_name: visitorName.trim(),
          gender: visitType === 'INDIVIDU' && !memberNumber.trim() ? guestGender : '',
          class_id: classId ? Number(classId) : null,
          group_count: visitType === 'ROMBONGAN' ? Number(groupCount) || 1 : 1,
          purpose: purpose.trim(),
        },
      });
      showToast('Kunjungan berhasil dicatat.');
      setMemberNumber('');
      setVisitorName('');
      setGuestGender('');
      loadVisits();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencatat kunjungan.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleRecordVisit} className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Footprints className="w-4 h-4 text-emerald-700" />
            <h2 className="text-sm font-bold text-slate-900">Catat Kunjungan Perpustakaan (SOP-06)</h2>
          </div>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setVisitType('INDIVIDU')}
              className={`px-3 py-1 text-xs font-medium rounded-md ${
                visitType === 'INDIVIDU' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Individu
            </button>
            <button
              type="button"
              onClick={() => setVisitType('ROMBONGAN')}
              className={`px-3 py-1 text-xs font-medium rounded-md ${
                visitType === 'ROMBONGAN' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Rombongan / Kelas
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-sm">
          {visitType === 'INDIVIDU' ? (
            <>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Anggota (Scan/Ketik)</label>
                <input
                  value={memberNumber}
                  onChange={(e) => setMemberNumber(e.target.value)}
                  placeholder="mis. ANG-2026-0001"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nama (non-anggota)</label>
                <input
                  value={visitorName}
                  onChange={(e) => setVisitorName(e.target.value)}
                  placeholder="Kosongkan jika pakai No. Anggota"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <div className="md:col-span-1">
                <label className="block text-xs font-medium text-slate-700 mb-1">L / P</label>
                <select
                  value={guestGender}
                  onChange={(e) => setGuestGender(e.target.value as '' | 'L' | 'P')}
                  disabled={Boolean(memberNumber.trim())}
                  aria-label="Jenis kelamin tamu non-anggota"
                  className="w-full px-2 py-2 border border-slate-300 rounded-lg bg-white text-xs disabled:bg-slate-100"
                >
                  <option value="">-</option>
                  <option value="L">L</option>
                  <option value="P">P</option>
                </select>
              </div>
            </>
          ) : (
            <>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">Kelas / Rombongan</label>
                <select
                  value={classId}
                  onChange={(e) => setClassId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">Jumlah Siswa Hadir</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={groupCount}
                  onChange={(e) => setGroupCount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                />
              </div>
            </>
          )}
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Tujuan Kunjungan</label>
            <input
              list="visit-purpose-options"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
            <datalist id="visit-purpose-options">
              <option value="Membaca & Mencari Referensi" />
              <option value="Peminjaman Buku" />
              <option value="Pengembalian Buku" />
              <option value="Literasi Kelas" />
              <option value="Tugas / Diskusi" />
            </datalist>
          </div>
          <div className="md:col-span-2 flex items-end">
            <button
              type="submit"
              className="w-full py-2 px-4 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
            >
              Simpan Hadir
            </button>
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          Catatan: setiap anggota yang melakukan peminjaman buku (melalui Sirkulasi maupun OPAC mandiri) otomatis tercatat sebagai kunjungan dengan tujuan <strong className="text-slate-700">Peminjaman Buku</strong>.
        </p>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl bg-white border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
            Catatan Kunjungan Terbaru
          </div>
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-500">Memuat data kunjungan...</div>
          ) : visits.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">Belum ada catatan kunjungan.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Waktu</th>
                    <th className="px-4 py-2.5 font-medium">Pengunjung / Kelas</th>
                    <th className="px-4 py-2.5 font-medium">Jenis</th>
                    <th className="px-4 py-2.5 font-medium text-right">Jumlah</th>
                    <th className="px-4 py-2.5 font-medium">Tujuan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visits.map((v) => (
                    <tr key={v.id}>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {v.visit_date} {v.visit_time}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{v.visitor_name}</div>
                        <div className="text-slate-500">
                          {v.member_number_snapshot || ''} {v.class_name_snapshot ? `· ${v.class_name_snapshot}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{v.visit_type}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{v.group_count}</td>
                      <td className="px-4 py-2.5 text-slate-600">{v.purpose || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-white border border-slate-200 overflow-hidden self-start">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Users className="w-4 h-4 text-emerald-700" />
            <span>Rekap Harian</span>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {dailyRecap.length === 0 ? (
              <div className="p-6 text-center text-slate-500">Belum ada rekap harian.</div>
            ) : (
              dailyRecap.map((d) => (
                <div key={d.visit_date} className="px-4 py-3 flex items-center justify-between">
                  <span className="font-mono text-slate-700">{d.visit_date}</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {d.total_visitors} orang ({d.entries} entri)
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
