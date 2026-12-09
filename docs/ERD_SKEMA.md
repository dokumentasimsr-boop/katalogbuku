# Diagram ERD & Skema Database SIPUS

## Diagram ERD (Mermaid)
```mermaid
erDiagram
  users ||--o{ sessions : memiliki
  users ||--o{ audit_logs : mencatat
  academic_years ||--o{ classes : menaungi
  classes ||--o{ members : berisi
  member_types ||--o{ members : mengatur_kuota
  categories ||--o{ book_titles : mengelompokkan
  book_titles ||--o{ book_copies : memiliki_salinan
  racks ||--o{ book_copies : menyimpan
  acquisition_sources ||--o{ book_copies : sumber_perolehan
  members ||--o{ loans : meminjam
  book_copies ||--o{ loans : dipinjam_dalam
  loans ||--o{ circulation_incidents : menimbulkan_F04
  book_titles ||--o{ reservations : diantrekan
  members ||--o{ reservations : memesan
  members ||--o{ visits : berkunjung
  inventory_assets ||--o{ inventory_maintenance : riwayat_F05
  literacy_programs ||--o{ reading_journals : menghasilkan_F07
  stock_opnames ||--o{ stock_opname_items : memeriksa
  book_copies ||--o{ stock_opname_items : diperiksa
```

## Pemisahan Judul & Eksemplar serta Keutuhan Histori
- `book_titles` menyimpan metadata bibliografis (ISBN, judul, pengarang, editor, penerbit, tahun, DDC, kategori, flag referensi).
- `book_copies` menyimpan salinan fisik dengan `accession_number` **UNIQUE** per eksemplar, lokasi rak, sumber perolehan, harga, kondisi, dan status (`TERSEDIA`, `DIPINJAM`, `RUSAK`, `HILANG`, `PERBAIKAN`, `DIHAPUS`).
- `loans` menyimpan *snapshot* `member_number_snapshot`, `member_name_snapshot`, `accession_number_snapshot`, dan `title_snapshot` serta `processed_by_name` sehingga pembaruan/pengarsipan data master tidak pernah merusak histori transaksi.
- Penghapusan judul/anggota/aset menggunakan *soft delete* (`archived_at`) dan memerlukan konfirmasi serta hak `SUPER_ADMIN` atau `KEPALA_PERPUSTAKAAN`.
