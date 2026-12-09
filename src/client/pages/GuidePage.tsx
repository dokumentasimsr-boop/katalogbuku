import React from 'react';

export function GuidePage() {
  return (
    <div className="space-y-6 max-w-4xl">
      <section className="rounded-xl bg-white border border-slate-200 p-6 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">1. Arsitektur, Kebutuhan & Asumsi Konfigurasi</h2>
        <p className="text-sm text-slate-700 leading-relaxed">
          SIPUS dibangun menggunakan arsitektur full-stack <strong>React 19 + TypeScript + Express + SQLite (WAL & BEGIN IMMEDIATE Locking)</strong> yang
          terintegrasi dua arah secara real-time dengan <strong>Google Sheets</strong> melalui <strong>Apps Script Bridge (Tanpa Login Gmail)</strong>, Service Account Server, maupun Google Sheets API v4 (OAuth opsional).
          Pemisahan tabel bibliografis (<code className="font-mono text-xs bg-slate-100 px-1 rounded">book_titles</code>) dan
          eksemplar fisik (<code className="font-mono text-xs bg-slate-100 px-1 rounded">book_copies</code>) memastikan satu judul
          dapat memiliki banyak nomor induk unik serta menjaga histori sirkulasi tetap utuh saat data master diperbarui.
        </p>
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-700 space-y-1.5">
          <div className="font-semibold text-slate-900">Daftar Asumsi Awal (Dapat Diubah melalui Pengaturan & Master Data):</div>
          <ul className="list-disc pl-5 space-y-1">
            <li>Jam layanan awal: Senin–Jumat, 07.30–14.00 WIB.</li>
            <li>Kuota Siswa: maksimal 2 eksemplar selama 7 hari, maksimal 1x perpanjangan (7 hari).</li>
            <li>Kuota Guru/Pendidik: maksimal 5 eksemplar selama 14 hari, maksimal 2x perpanjangan, dapat meminjam referensi.</li>
            <li>Denda keterlambatan default: tidak diberlakukan (Rp 0 — pendekatan pembinaan sesuai opsi Paket Administrasi v1.0).</li>
            <li>Konteks awal ±90 siswa tidak dikunci; sistem mendukung penambahan kelas, anggota, judul, dan eksemplar tanpa batas tetap.</li>
          </ul>
        </div>
      </section>

      <section className="rounded-xl bg-white border border-slate-200 p-6 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">2. Diagram Hubungan Entitas (ERD Ringkas)</h2>
        <pre className="text-xs font-mono bg-[#0F241D] text-emerald-100 p-4 rounded-lg overflow-x-auto leading-relaxed">
{`[users] 1──N [sessions]
[users] 1──N [audit_logs]

[academic_years] 1──N [classes] 1──N [members] N──1 [member_types]
[categories]     1──N [book_titles] 1──N [book_copies] N──1 [racks]
                                              │          N──1 [acquisition_sources]
                                              │
[members] 1──N [loans] N──1 [book_copies] ────┘
                  │
                  └──1──N [circulation_incidents] (F-04)

[book_titles] 1──N [reservations] N──1 [members]
[members]     1──N [visits] (individu / rombongan kelas)
[inventory_assets] 1──N [inventory_maintenance] (F-05)
[literacy_programs] 1──N [reading_journals] (F-07)
[stock_opnames] 1──N [stock_opname_items] (F-09)
[admin_documents] (SOP, Program Kerja, Surat, F-01..F-10)

Google Sheets (17 Tab Terstruktur) <==[Push Otomatis + Pull Real-Time]==> SQLite WAL`}
        </pre>
      </section>

      <section className="rounded-xl bg-white border border-slate-200 p-6 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">3. Alur Kerja Operasional & Sinkronisasi Spreadsheet</h2>
        <ol className="list-decimal pl-5 text-sm text-slate-700 space-y-1.5">
          <li>Super Admin menyelesaikan Setup Awal akun (tanpa kata sandi bawaan) lalu mengatur profil sekolah, kelas, rak, kategori, aturan sirkulasi, dan akun petugas.</li>
          <li>Kepala Perpustakaan / Super Admin menautkan Google Spreadsheet melalui menu <strong>Pengaturan &amp; Audit → Sinkronisasi Spreadsheet</strong> (buat baru atau hubungkan yang sudah ada).</li>
          <li>Petugas memasukkan atau mengimpor koleksi bibliografis dan eksemplar (template XLSX/CSV tetap tersedia), serta mendaftarkan anggota dengan data minimal.</li>
          <li>Setiap transaksi atau input di website otomatis dikirim ke 17 tab Google Spreadsheet; sebaliknya, edit langsung pada tab Spreadsheet otomatis diperbarui ke halaman website terkait.</li>
          <li>Siswa, guru, dan pemustaka mengakses halaman publik OPAC untuk mencari ketersediaan buku, mengisi Jurnal Membaca/Resensi (F-07), dan mengisi Survei Kepuasan Pemustaka (F-06) tanpa perlu login dan tanpa membuka data pribadi anggota lain.</li>
          <li>Petugas memproses peminjaman, pengembalian, perpanjangan, antrean reservasi, kunjungan, inventaris, literasi, dokumen administrasi, serta stock opname berkala.</li>
          <li>Kepala Perpustakaan dan Kepala Sekolah meninjau dashboard, laporan agregat, validasi laporan, serta backup terverifikasi.</li>
        </ol>
      </section>

      <section className="rounded-xl bg-white border border-slate-200 p-6 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">4. Keterbatasan Saat Ini & Rencana Pengembangan</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-700">
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-semibold text-slate-900">Keterbatasan Saat Ini</div>
            <ul className="list-disc pl-4 space-y-1">
              <li>Mode Google Apps Script / Service Account disarankan agar sinkronisasi berjalan 24 jam tanpa login Gmail di browser petugas; mode OAuth opsional memerlukan sesi Google aktif di tab browser.</li>
              <li>Notifikasi keterlambatan belum mengirim pesan WhatsApp/Email eksternal otomatis (masih berupa daftar tindak lanjut di sistem).</li>
              <li>Pemindaian barcode menggunakan keyboard-wedge scanner pada kolom input nomor induk/anggota.</li>
            </ul>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-1.5">
            <div className="font-semibold text-slate-900">Rencana Pengembangan Lanjutan</div>
            <ul className="list-disc pl-4 space-y-1">
              <li>Integrasi cetak label punggung buku (call number) & kartu anggota dengan kode QR.</li>
              <li>Cadangan file snapshot JSON otomatis ke Google Drive sekolah.</li>
              <li>Portal login siswa mandiri untuk memantau riwayat pinjam dan antrean reservasi pribadi.</li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
