# Dokumen Kebutuhan, Asumsi & Arsitektur Sistem (SIPUS)

**Nama Awal Layanan:** Perpustakaan SMP IT Al Bashiroh Turen  
**Acuan Administrasi:** Paket Administrasi Perpustakaan Sekolah v1.0 (2026)

## 1. Pilihan Stack Teknologi
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4 (responsif untuk desktop perpustakaan dan ponsel).
- **Backend:** Node.js + Express (`server.ts`) dengan middleware keamanan (RBAC, validasi server-side, proteksi CSRF, sanitasi input/URL).
- **Database:** SQLite via `node:sqlite` (`DatabaseSync`, mode WAL, `foreign_keys = ON`) dengan transaksi penguncian atomik (`BEGIN IMMEDIATE`) untuk mencegah konflik stok/peminjaman ganda secara bersamaan.
- **Ekspor/Impor:** `xlsx` (Excel/CSV) dan `jspdf` + `jspdf-autotable` (PDF).

## 2. Daftar Asumsi Awal (Dapat Diubah Melalui Pengaturan)
Karena beberapa kebijakan sekolah ditandai titik-titik pada Paket Administrasi v1.0, sistem menggunakan konfigurasi awal berikut yang seluruhnya dapat diedit melalui menu **Pengaturan** dan **Master Data**:
1. **Jam layanan awal:** Senin–Jumat, 07.30–14.00 WIB.
2. **Aturan pinjam Siswa (asumsi):** Maksimal 2 eksemplar, lama pinjam 7 hari kalender, maksimal 1x perpanjangan (7 hari), tidak dapat meminjam koleksi referensi.
3. **Aturan pinjam Guru/Staf (asumsi):** Maksimal 5 eksemplar selama 14 hari (Guru) / 3 eksemplar selama 14 hari (Staf).
4. **Denda keterlambatan (asumsi):** Rp 0 / tidak diberlakukan (pendekatan pembinaan), dapat diaktifkan di Pengaturan.
5. **Skala layanan:** Konteks awal ±90 siswa tidak dikunci pada database; anggota, kelas, buku, dan eksemplar dapat bertambah tanpa batas tetap.

## 3. Peran Pengguna & Prinsip Least Privilege
1. **SUPER_ADMIN:** Pengaturan sistem, manajemen akun & peran, backup/restore, audit log, dan seluruh modul operasional.
2. **KEPALA_PERPUSTAKAAN:** Dashboard, validasi laporan, kebijakan sirkulasi, pengesahan dokumen/stock opname, seluruh data operasional.
3. **PETUGAS:** Pengolahan katalog/eksemplar, pendaftaran anggota, sirkulasi, kunjungan, inventaris, literasi, administrasi.
4. **KEPALA_SEKOLAH:** Akses baca dashboard, laporan statistik, program kerja, dan ringkasan audit tanpa kemampuan mutasi atau akses data pribadi berlebih.
5. **PENGUNJUNG (Publik / OPAC):** Pencarian katalog OPAC, ketersediaan koleksi, profil, jam layanan, dan tata tertib. **Tidak pernah** menerima data pribadi siswa atau identitas peminjam.

## 4. Keterbatasan Saat Ini & Rencana Pengembangan
- **Keterbatasan:** Penyimpanan SQLite lokal dirancang untuk 1 server perpustakaan sekolah; pengingat jatuh tempo belum terhubung ke gateway WhatsApp/Email; pemindaian barcode menggunakan scanner USB mode keyboard-wedge.
- **Rencana Pengembangan:** Cetak label punggung buku (call number) & kartu anggota QR, sinkronisasi backup ke Google Drive sekolah melalui OAuth, serta portal mandiri siswa untuk melihat riwayat pinjam pribadi dan mengirim resensi F-07.
