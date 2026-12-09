# Skenario Uji & Verifikasi Kualitas SIPUS

Pengujian otomatis dijalankan melalui perintah:
```bash
npm test
```
(`tsx --test tests/sipus.test.ts`)

## Daftar Skenario Uji Terverifikasi
1. **Setup Awal Aman & Anti-Replay:** Rute `/api/auth/setup` membuat Super Admin pertama dan menolak percobaan setup ulang (`409`).
2. **Nomor Induk Duplikat:** Penambahan eksemplar dengan `accession_number` yang sudah ada ditolak (`409`).
3. **Anggota Nonaktif:** Anggota berstatus `NONAKTIF` ditolak saat transaksi pinjam (`400`).
4. **Buku Tidak Tersedia & Referensi:** Eksemplar berstatus `DIPINJAM` ditolak (`409`); koleksi referensi ditolak untuk siswa (`400`).
5. **Batas Pinjam Tercapai:** Peminjaman ke-3 oleh siswa (kuota maks 2) ditolak (`400`).
6. **Transaksi Bersamaan (Concurrency Lock):** Dua permintaan peminjaman paralel pada 1 eksemplar yang sama — tepat 1 sukses (`201`) dan 1 ditolak (`409`) oleh transaksi SQLite `BEGIN IMMEDIATE`.
7. **Perpanjangan & Batas Perpanjangan:** Perpanjangan ke-1 sukses, perpanjangan ke-2 melebihi kuota ditolak (`400`).
8. **Pengembalian & Keterlambatan:** Pengembalian memulihkan status eksemplar `TERSEDIA`; transaksi melewati `due_date` terdeteksi otomatis (`is_overdue: true`) di Sirkulasi dan Dashboard.
9. **Hak Akses (RBAC) & Privasi OPAC:** Pengunjung tidak bisa mengakses endpoint internal (`401`); OPAC tidak membocorkan nama/nomor peminjam; Kepala Sekolah hanya dapat membaca laporan dan ditolak (`403`) saat mencoba menulis katalog; Petugas ditolak (`403`) saat mencoba membuat backup.
10. **Konsistensi Dashboard & Backup/Restore:** Angka KPI dashboard cocok 100% dengan baris SQLite sebelum dan sesudah proses backup -> mutasi -> pemulihan (`restore`).
