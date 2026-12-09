# Panduan Instalasi, Konfigurasi, Deployment & Penggunaan SIPUS

## 1. Instalasi & Konfigurasi
1. Pastikan Node.js v22+ terpasang.
2. Instal dependensi: `npm install`.
3. Salin `.env.example` menjadi `.env` bila ingin menyesuaikan path database (`SIPUS_DB_PATH`) atau direktori backup (`SIPUS_BACKUP_DIR`).
4. Jalankan mode pengembangan: `npm run dev` (berjalan pada port `3000`).
5. Untuk produksi: jalankan `npm run build` lalu `npm start` (`NODE_ENV=production tsx server.ts`).

## 2. Proses Setup Akun Awal (Aman Tanpa Hardcoded Password)
1. Buka aplikasi pada browser. Jika database belum memiliki akun pengelola, sistem otomatis menampilkan **Setup Awal Super Admin**.
2. Isi username, nama lengkap, email (opsional), dan kata sandi kuat (minimal 8 karakter kombinasi huruf dan angka).
3. Setelah tersimpan, kata sandi di-hash menggunakan `crypto.scrypt` + *salt* acak per pengguna dan rute setup terkunci permanen (`409`).
4. Super Admin dapat membuat akun tambahan untuk **Kepala Perpustakaan**, **Petugas Layanan**, dan **Kepala Sekolah** melalui menu **Pengaturan & Audit -> Manajemen Akun & RBAC**.

## 3. Penggunaan Data Contoh [DEMO] & Template Impor
- Super Admin dapat memuat atau menghapus seluruh data berlabel `[DEMO]` kapan saja melalui **Pengaturan & Audit -> Backup, Restore & Data DEMO** tanpa memengaruhi data produksi.
- Template impor koleksi (`template-impor-koleksi-sipus.xlsx`) dan anggota (`template-impor-anggota-sipus.xlsx`) dapat diunduh langsung pada halaman **Katalog & Koleksi** dan **Anggota**.

## 4. Backup & Pemulihan (Restore)
- Backup otomatis berjalan terjadwal setiap 24 jam (dapat diubah di Pengaturan) ke direktori `data/backups/` dengan checksum **SHA-256**.
- Super Admin dapat membuat backup manual, mengunduh file JSON backup, atau memulihkan sistem melalui tombol **Pulihkan** (sistem selalu membuat backup pengaman `PRA_RESTORE` sebelum menimpa database).

## 5. Sinkronisasi Real-Time Google Sheets (2 Arah Tanpa Wajib Login Gmail)
- **Cara Direkomendasikan (Tanpa Login Gmail):** Buka **Pengaturan & Audit -> Sinkronisasi Spreadsheet**, salin **Kode Apps Script** lalu pasang di Google Spreadsheet sekolah (**Ekstensi -> Apps Script -> Terapkan sebagai Aplikasi Web -> Siapa saja / Anyone**), kemudian tempel URL `/exec` ke SIPUS. Seluruh komputer dan petugas otomatis sinkron 24 jam tanpa login akun Google.
- **Opsi Alternatif (OAuth / Service Account):** Admin juga dapat login akun Google secara opsional atau mengisi variabel lingkungan `GOOGLE_SERVICE_ACCOUNT_JSON` di server.
- Setelah terhubung dengan mode **Auto-Sync**, setiap input/ubah data dari halaman web SIPUS otomatis tersimpan ke 11 tab Google Spreadsheet (`Judul_Koleksi`, `Eksemplar`, `Anggota`, `Sirkulasi`, `Kunjungan`, `Inventaris_Sarana`, `Literasi_Program`, `Jurnal_Membaca`, `Administrasi_SOP`, `Pengaturan_Profil`, `Master_Kelas_Rak_Kategori`), dan edit langsung di Spreadsheet otomatis ditarik ke website secara real-time.

