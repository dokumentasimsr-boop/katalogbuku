export type UserRole =
  | 'SUPER_ADMIN'
  | 'KEPALA_PERPUSTAKAAN'
  | 'PETUGAS'
  | 'KEPALA_SEKOLAH'
  | 'PENGUNJUNG';

export type StaffRole = Exclude<UserRole, 'PENGUNJUNG'>;

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role: StaffRole;
  is_active: number;
  last_login_at: string | null;
}

export type CopyCondition = 'BAIK' | 'RUSAK_RINGAN' | 'RUSAK_BERAT' | 'HILANG';
export type CopyStatus = 'TERSEDIA' | 'DIPINJAM' | 'RUSAK' | 'HILANG' | 'DIHAPUS' | 'PERBAIKAN';
export type MemberStatus = 'AKTIF' | 'NONAKTIF' | 'LULUS_PINDAH';
export type MemberGender = '' | 'L' | 'P';
export type LoanStatus = 'DIPINJAM' | 'KEMBALI' | 'TERLAMBAT' | 'HILANG' | 'RUSAK' | 'SELESAI_GANTI';

export interface LibrarySettingsMap {
  nama_perpustakaan: string;
  nama_sekolah: string;
  alamat: string;
  kepala_sekolah: string;
  kepala_perpustakaan: string;
  jumlah_sasaran: string;
  luas_ruang: string;
  jam_layanan: string;
  visi: string;
  misi: string;
  tujuan: string;
  logo_data_url: string;
  format_nomor_induk: string;
  format_nomor_anggota: string;
  format_nomor_transaksi: string;
  periode_laporan_default: string;
  backup_interval_hours: string;
  reservasi_aktif: string;
  denda_aktif: string;
  denda_per_hari: string;
  session_timeout_minutes: string;
  tata_tertib: string;
  catatan_asumsi: string;
  [key: string]: string;
}

export interface AcademicYear {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  is_active: number;
}

export interface SchoolClass {
  id: number;
  name: string;
  level: string;
  academic_year_id: number | null;
  academic_year_name?: string;
  is_active: number;
}

export interface Category {
  id: number;
  code: string;
  name: string;
  ddc_prefix: string;
  description: string;
  is_active: number;
}

export interface Rack {
  id: number;
  code: string;
  name: string;
  location_detail: string;
  is_active: number;
}

export interface AcquisitionSource {
  id: number;
  name: string;
  description: string;
  is_active: number;
}

export interface MemberType {
  id: number;
  code: string;
  name: string;
  max_loans: number;
  loan_days: number;
  max_extensions: number;
  extension_days: number;
  can_borrow_reference: number;
  is_active: number;
}

export interface BookTitle {
  id: number;
  isbn: string;
  title: string;
  author: string;
  editor: string;
  publisher: string;
  publish_place: string;
  publish_year: string;
  edition: string;
  language: string;
  description: string;
  subject: string;
  ddc_class: string;
  category_id: number | null;
  category_name?: string;
  cover_url: string;
  is_reference_only: number;
  is_demo: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  total_copies?: number;
  available_copies?: number;
  rack_id?: number | null;
  rack_locations?: string | null;
  distinct_rack_count?: number;
}

export interface BookCopy {
  id: number;
  title_id: number;
  accession_number: string;
  barcode: string;
  rack_id: number | null;
  rack_code?: string;
  rack_name?: string;
  source_id: number | null;
  source_name?: string;
  received_date: string;
  price: number;
  condition: CopyCondition;
  status: CopyStatus;
  notes: string;
  is_demo: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  title?: string;
  author?: string;
  isbn?: string;
  ddc_class?: string;
  is_reference_only?: number;
}

export interface Member {
  id: number;
  member_number: string;
  full_name: string;
  gender: MemberGender;
  student_emp_id: string;
  member_type_id: number;
  member_type_name?: string;
  member_type_code?: string;
  class_id: number | null;
  class_name?: string;
  entry_year: string;
  status: MemberStatus;
  registered_at: string;
  notes: string;
  is_demo: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  active_loans_count?: number;
}

export interface LoanRecord {
  id: number;
  loan_code: string;
  copy_id: number;
  member_id: number;
  member_number_snapshot: string;
  member_name_snapshot: string;
  accession_number_snapshot: string;
  title_snapshot: string;
  loan_date: string;
  due_date: string;
  return_date: string | null;
  extended_count: number;
  status: LoanStatus;
  overdue_days: number;
  fine_amount: number;
  estimated_fine_amount?: number;
  processed_by_id: number | null;
  processed_by_name: string;
  returned_by_id: number | null;
  returned_by_name: string | null;
  notes: string;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  KEPALA_PERPUSTAKAAN: 'Kepala Perpustakaan',
  PETUGAS: 'Petugas Layanan',
  KEPALA_SEKOLAH: 'Kepala Sekolah / Pimpinan',
  PENGUNJUNG: 'Pengunjung (OPAC)',
};

export const ROLE_PERMISSIONS = {
  canManageSystem: (role: StaffRole) => role === 'SUPER_ADMIN',
  canManagePolicy: (role: StaffRole) => role === 'SUPER_ADMIN' || role === 'KEPALA_PERPUSTAKAAN',
  canValidateReports: (role: StaffRole) => role === 'SUPER_ADMIN' || role === 'KEPALA_PERPUSTAKAAN',
  canOperateCatalogAndCirculation: (role: StaffRole) =>
    role === 'SUPER_ADMIN' || role === 'KEPALA_PERPUSTAKAAN' || role === 'PETUGAS',
  canArchiveCriticalData: (role: StaffRole) => role === 'SUPER_ADMIN' || role === 'KEPALA_PERPUSTAKAAN',
  canViewReports: (role: StaffRole) =>
    role === 'SUPER_ADMIN' ||
    role === 'KEPALA_PERPUSTAKAAN' ||
    role === 'PETUGAS' ||
    role === 'KEPALA_SEKOLAH',
};

const CLASS_DISPLAY_ORDER = [
  'VII-A',
  'VII-B',
  'VIII-A',
  'VIII-B',
  'IX-A',
  'IX-B',
  'XA',
  'XB',
  'XIA',
  'XIB',
  'XIIA',
  'XIIB',
  'GURU & STAF',
  'UMUM',
];

export function sortSchoolClasses<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const idxA = CLASS_DISPLAY_ORDER.indexOf(a.name.trim().toUpperCase());
    const idxB = CLASS_DISPLAY_ORDER.indexOf(b.name.trim().toUpperCase());
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.name.localeCompare(b.name, 'id');
  });
}
