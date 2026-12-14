import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';

interface ProgramRow {
  id: number;
  title: string;
  schedule_date: string;
  facilitator: string;
  target_participants: string;
  participants_count: number;
  status: string;
  documentation_notes: string;
  evaluation_summary: string;
}

interface JournalRow {
  id: number;
  student_name: string;
  class_name: string;
  journal_date: string;
  book_title: string;
  book_author: string;
  summary: string;
  key_lesson: string;
  recommendation: string;
}

interface SurveyRow {
  id: number;
  survey_date: string;
  respondent_role: string;
  ease_finding_books: number;
  staff_friendliness: number;
  room_comfort: number;
  collection_availability: number;
  suggestion: string;
}

export function LiteracyPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'programs' | 'journals' | 'surveys'>('programs');
  const [programs, setPrograms] = useState<ProgramRow[]>([]);
  const [journals, setJournals] = useState<JournalRow[]>([]);
  const [surveys, setSurveys] = useState<SurveyRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [pForm, setPForm] = useState({
    title: '',
    schedule_date: new Date().toISOString().slice(0, 10),
    facilitator: 'Tim Literasi Sekolah',
    target_participants: 'Siswa Kelas VII–IX',
    participants_count: '30',
    status: 'DIRENCANAKAN',
    documentation_notes: '',
    evaluation_summary: '',
  });

  const [jForm, setJForm] = useState({
    student_name: '',
    class_name: 'VII-A',
    journal_date: new Date().toISOString().slice(0, 10),
    book_title: '',
    book_author: '',
    summary: '',
    key_lesson: '',
    recommendation: '',
  });

  const [sForm, setSForm] = useState({
    respondent_role: 'Siswa',
    ease_finding_books: '4',
    staff_friendliness: '4',
    room_comfort: '4',
    collection_availability: '3',
    suggestion: '',
  });

  const [deleteSurveyTarget, setDeleteSurveyTarget] = useState<SurveyRow | null>(null);
  const [deletingSurvey, setDeletingSurvey] = useState(false);

  const loadData = (silent = false) => {
    if (!silent) setLoading(true);
    apiRequest<{ programs: ProgramRow[]; journals: JournalRow[]; surveys: SurveyRow[] }>('/literacy/all')
      .then((res) => {
        setPrograms(res.programs);
        setJournals(res.journals);
        setSurveys(res.surveys);
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    loadData(false);
    const onUpdated = () => loadData(true);
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const addProgram = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/literacy/programs', {
        method: 'POST',
        json: { ...pForm, participants_count: Number(pForm.participants_count) || 0 },
      });
      showToast('Program literasi berhasil ditambahkan.');
      setPForm({ ...pForm, title: '', documentation_notes: '', evaluation_summary: '' });
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah program.', 'error');
    }
  };

  const updateProgramStatus = async (id: number, status: string) => {
    await apiRequest(`/literacy/programs/${id}`, { method: 'PATCH', json: { status } });
    showToast('Status program literasi diperbarui.');
    loadData();
  };

  const addJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/literacy/journals', { method: 'POST', json: jForm });
      showToast('Jurnal membaca (F-07) berhasil disimpan.');
      setJForm({ ...jForm, student_name: '', book_title: '', book_author: '', summary: '', key_lesson: '', recommendation: '' });
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan jurnal.', 'error');
    }
  };

  const addSurvey = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/literacy/surveys', {
        method: 'POST',
        json: {
          ...sForm,
          ease_finding_books: Number(sForm.ease_finding_books),
          staff_friendliness: Number(sForm.staff_friendliness),
          room_comfort: Number(sForm.room_comfort),
          collection_availability: Number(sForm.collection_availability),
        },
      });
      showToast('Hasil survei kepuasan (F-06) berhasil direkam.');
      setSForm({ ...sForm, suggestion: '' });
      loadData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan survei.', 'error');
    }
  };

  const handleDeleteSurvey = async () => {
    if (!deleteSurveyTarget) return;
    setDeletingSurvey(true);
    try {
      await apiRequest(`/literacy/surveys/${deleteSurveyTarget.id}`, { method: 'DELETE' });
      showToast('Data responden survei berhasil dihapus.');
      setDeleteSurveyTarget(null);
      loadData(true);
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'survey-delete' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus data responden survei.', 'error');
    } finally {
      setDeletingSurvey(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {[
          { k: 'programs', label: 'Program & Evaluasi Literasi' },
          { k: 'journals', label: 'Jurnal Membaca / Resensi (F-07)' },
          { k: 'surveys', label: 'Survei Kepuasan Pemustaka (F-06)' },
        ].map((item) => (
          <button
            key={item.k}
            type="button"
            onClick={() => setTab(item.k as typeof tab)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === item.k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'programs' && (
        <div className="space-y-6">
          <form onSubmit={addProgram} className="rounded-xl bg-white border border-slate-200 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Tambah Program / Gerakan Literasi</h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Nama Kegiatan *</label>
                <input
                  required
                  value={pForm.title}
                  onChange={(e) => setPForm({ ...pForm, title: e.target.value })}
                  placeholder="mis. Tantangan Baca 15 Menit Pagi"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Jadwal Pelaksanaan</label>
                <input
                  type="date"
                  value={pForm.schedule_date}
                  onChange={(e) => setPForm({ ...pForm, schedule_date: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Peserta (Jumlah)</label>
                <input
                  type="number"
                  min="0"
                  value={pForm.participants_count}
                  onChange={(e) => setPForm({ ...pForm, participants_count: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Catatan Dokumentasi</label>
                <input
                  value={pForm.documentation_notes}
                  onChange={(e) => setPForm({ ...pForm, documentation_notes: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Evaluasi Singkat</label>
                <input
                  value={pForm.evaluation_summary}
                  onChange={(e) => setPForm({ ...pForm, evaluation_summary: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full py-2 px-4 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Simpan Program</span>
                </button>
              </div>
            </div>
          </form>

          <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Jadwal</th>
                  <th className="px-4 py-3 font-medium">Program & Sasaran</th>
                  <th className="px-4 py-3 font-medium">Peserta</th>
                  <th className="px-4 py-3 font-medium">Dokumentasi & Evaluasi</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">Memuat...</td>
                  </tr>
                ) : programs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">Belum ada program literasi.</td>
                  </tr>
                ) : (
                  programs.map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-3 font-mono">{p.schedule_date}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{p.title}</div>
                        <div className="text-slate-500">{p.facilitator} · {p.target_participants}</div>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums">{p.participants_count}</td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{p.documentation_notes || '-'}</div>
                        {p.evaluation_summary && <div className="text-slate-500">Evaluasi: {p.evaluation_summary}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          value={p.status}
                          onChange={(e) => updateProgramStatus(p.id, e.target.value)}
                          className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                        >
                          <option value="DIRENCANAKAN">Direncanakan</option>
                          <option value="BERJALAN">Berjalan</option>
                          <option value="SELESAI">Selesai</option>
                        </select>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'journals' && (
        <div className="space-y-6">
          <form onSubmit={addJournal} className="rounded-xl bg-white border border-slate-200 p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Input Jurnal Membaca / Resensi Siswa (F-07)</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                required
                placeholder="Nama Siswa *"
                value={jForm.student_name}
                onChange={(e) => setJForm({ ...jForm, student_name: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                placeholder="Kelas (mis. VII-A)"
                value={jForm.class_name}
                onChange={(e) => setJForm({ ...jForm, class_name: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                type="date"
                value={jForm.journal_date}
                onChange={(e) => setJForm({ ...jForm, journal_date: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
              <input
                required
                placeholder="Judul Buku *"
                value={jForm.book_title}
                onChange={(e) => setJForm({ ...jForm, book_title: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                placeholder="Penulis Buku"
                value={jForm.book_author}
                onChange={(e) => setJForm({ ...jForm, book_author: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <input
                placeholder="Rekomendasi untuk teman"
                value={jForm.recommendation}
                onChange={(e) => setJForm({ ...jForm, recommendation: e.target.value })}
                className="px-3 py-2 border border-slate-300 rounded-lg"
              />
              <textarea
                rows={2}
                placeholder="Ringkasan gagasan utama"
                value={jForm.summary}
                onChange={(e) => setJForm({ ...jForm, summary: e.target.value })}
                className="md:col-span-2 px-3 py-2 border border-slate-300 rounded-lg"
              />
              <div className="flex flex-col justify-between gap-2">
                <input
                  placeholder="Hal menarik / pelajaran"
                  value={jForm.key_lesson}
                  onChange={(e) => setJForm({ ...jForm, key_lesson: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-lg"
                />
                <button type="submit" className="py-2 px-4 text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 font-medium">
                  Simpan Resensi F-07
                </button>
              </div>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {journals.map((j) => (
              <div key={j.id} className="rounded-xl bg-white border border-slate-200 p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between text-slate-500">
                  <span>{j.student_name} · {j.class_name}</span>
                  <span className="font-mono">{j.journal_date}</span>
                </div>
                <div className="text-sm font-semibold text-slate-900">{j.book_title}</div>
                <p className="text-slate-700">{j.summary}</p>
                {j.key_lesson && <div className="text-emerald-800">Pelajaran: {j.key_lesson}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'surveys' && (
        <div className="space-y-6">
          <form onSubmit={addSurvey} className="rounded-xl bg-white border border-slate-200 p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Rekam Survei Kepuasan Pemustaka (F-06 · Skala 1–4)</h3>
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Responden</label>
                <select
                  value={sForm.respondent_role}
                  onChange={(e) => setSForm({ ...sForm, respondent_role: e.target.value })}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Siswa">Siswa</option>
                  <option value="Guru">Guru</option>
                  <option value="Staf">Staf</option>
                  <option value="Umum">Umum</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Kemudahan Cari Buku</label>
                <select
                  value={sForm.ease_finding_books}
                  onChange={(e) => setSForm({ ...sForm, ease_finding_books: e.target.value })}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="4">4 (Sangat Baik)</option>
                  <option value="3">3 (Baik)</option>
                  <option value="2">2 (Cukup)</option>
                  <option value="1">1 (Kurang)</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Keramahan Layanan</label>
                <select
                  value={sForm.staff_friendliness}
                  onChange={(e) => setSForm({ ...sForm, staff_friendliness: e.target.value })}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="4">4</option>
                  <option value="3">3</option>
                  <option value="2">2</option>
                  <option value="1">1</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Kenyamanan Ruang</label>
                <select
                  value={sForm.room_comfort}
                  onChange={(e) => setSForm({ ...sForm, room_comfort: e.target.value })}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="4">4</option>
                  <option value="3">3</option>
                  <option value="2">2</option>
                  <option value="1">1</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Ketersediaan Koleksi</label>
                <select
                  value={sForm.collection_availability}
                  onChange={(e) => setSForm({ ...sForm, collection_availability: e.target.value })}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white font-mono"
                >
                  <option value="4">4</option>
                  <option value="3">3</option>
                  <option value="2">2</option>
                  <option value="1">1</option>
                </select>
              </div>
              <div className="flex items-end">
                <button type="submit" className="w-full py-2 px-3 text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 font-medium">
                  Simpan Survei
                </button>
              </div>
              <div className="col-span-2 md:col-span-6">
                <input
                  placeholder="Saran perbaikan dari pemustaka..."
                  value={sForm.suggestion}
                  onChange={(e) => setSForm({ ...sForm, suggestion: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </form>

          <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Tanggal</th>
                  <th className="px-4 py-2.5 font-medium">Responden</th>
                  <th className="px-4 py-2.5 font-medium text-right">Cari Buku</th>
                  <th className="px-4 py-2.5 font-medium text-right">Layanan</th>
                  <th className="px-4 py-2.5 font-medium text-right">Ruang</th>
                  <th className="px-4 py-2.5 font-medium text-right">Koleksi</th>
                  <th className="px-4 py-2.5 font-medium">Saran</th>
                  <th className="px-4 py-2.5 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {surveys.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                      Belum ada responden survei kepuasan pemustaka.
                    </td>
                  </tr>
                ) : (
                  surveys.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono">{s.survey_date}</td>
                      <td className="px-4 py-2.5">{s.respondent_role}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{s.ease_finding_books}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{s.staff_friendliness}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{s.room_comfort}</td>
                      <td className="px-4 py-2.5 text-right font-mono">{s.collection_availability}</td>
                      <td className="px-4 py-2.5 text-slate-600">{s.suggestion || '-'}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setDeleteSurveyTarget(s)}
                          title="Hapus responden survei"
                          className="px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded hover:bg-red-50 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                          <span>Hapus</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteSurveyTarget)}
        title="Hapus Responden Survei?"
        description={
          deleteSurveyTarget
            ? `Data survei kepuasan dari responden "${deleteSurveyTarget.respondent_role}" tanggal ${deleteSurveyTarget.survey_date} akan dihapus permanen dan langsung memperbarui indeks kepuasan layanan.`
            : ''
        }
        confirmLabel="Hapus"
        destructive
        loading={deletingSurvey}
        onConfirm={handleDeleteSurvey}
        onCancel={() => setDeleteSurveyTarget(null)}
      />
    </div>
  );
}
