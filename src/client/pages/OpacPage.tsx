import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  BookOpen,
  Clock,
  MapPin,
  ShieldCheck,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  BookPlus,
  UserCheck,
  CheckCircle2,
  AlertCircle,
  PenLine,
  ClipboardCheck,
  BarChart3,
  Send,
  Footprints,
  Users,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { sortSchoolClasses, type AuthUser, type LoanRecord } from '../../shared/types.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';

interface OpacProfile {
  nama_perpustakaan: string;
  nama_sekolah: string;
  alamat: string;
  kepala_sekolah: string;
  kepala_perpustakaan: string;
  jam_layanan: string;
  visi: string;
  misi: string;
  tujuan: string;
  logo_data_url: string;
  tata_tertib: string;
}

interface OpacItem {
  id: number;
  isbn: string;
  title: string;
  author: string;
  publisher: string;
  publish_year: string;
  subject: string;
  ddc_class: string;
  description: string;
  is_reference_only: number;
  is_demo: number;
  category_name: string | null;
  total_copies: number;
  available_copies: number;
  rack_locations: string | null;
}

interface AvailableCopyOption {
  id: number;
  title_id: number;
  accession_number: string;
  barcode: string;
  condition: string;
  status: string;
  rack_code: string | null;
  rack_name: string | null;
}

interface BorrowerCandidate {
  id: number;
  member_number: string;
  full_name: string;
  status: string;
  class_name: string | null;
  member_type_code: string;
  member_type_name: string;
  max_loans: number;
  loan_days: number;
  can_borrow_reference: number;
  active_loans_count: number;
  overdue_loans_count: number;
  eligible: boolean;
  ineligible_reason: string;
}

interface OpacPageProps {
  isEmbedded?: boolean;
  user?: AuthUser | null;
  onRequestLogin?: () => void;
  onStaffLoginSuccess?: (user: AuthUser, openBookId?: number) => void;
  initialOpenBookId?: number | null;
  onInitialBookHandled?: () => void;
}

interface PublicJournalItem {
  id: number;
  program_id: number | null;
  program_title: string | null;
  student_name: string;
  class_name: string;
  journal_date: string;
  book_title: string;
  book_author: string;
  summary: string;
  key_lesson: string;
  recommendation: string;
  is_demo: number;
}

interface PublicSurveySummary {
  total_responses: number;
  avg_ease_finding_books: number;
  avg_staff_friendliness: number;
  avg_room_comfort: number;
  avg_collection_availability: number;
  overall_avg: number;
  role_breakdown: Array<{ respondent_role: string; total: number }>;
}

interface PublicVisitSummary {
  today_date: string;
  today_visitors: number;
  today_entries: number;
  total_visitors: number;
  total_entries: number;
  purpose_breakdown: Array<{ purpose: string; entries: number; total_visitors: number }>;
  daily_recap: Array<{ visit_date: string; entries: number; total_visitors: number }>;
}

type OpacTabKey = 'katalog' | 'visits' | 'journals' | 'surveys' | 'profil';

function getInitialOpacTab(): OpacTabKey {
  if (typeof window === 'undefined') return 'katalog';
  const hash = window.location.hash.toLowerCase();
  if (hash === '#kunjungan' || hash === '#visits' || hash === '#sop-06') return 'visits';
  if (hash === '#jurnal' || hash === '#f-07') return 'journals';
  if (hash === '#survei' || hash === '#f-06') return 'surveys';
  if (hash === '#profil') return 'profil';
  return 'katalog';
}

function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysLocal(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const SURVEY_SCALE_LABELS: Array<{ score: number; label: string }> = [
  { score: 1, label: '1 · Kurang' },
  { score: 2, label: '2 · Cukup' },
  { score: 3, label: '3 · Baik' },
  { score: 4, label: '4 · Sangat Baik' },
];

export function OpacPage({
  isEmbedded = false,
  user = null,
  onRequestLogin,
  initialOpenBookId = null,
  onInitialBookHandled,
}: OpacPageProps) {
  const { showToast } = useToast();
  const [activeUser, setActiveUser] = useState<AuthUser | null>(user);

  useEffect(() => {
    setActiveUser(user);
  }, [user]);

  const [profile, setProfile] = useState<OpacProfile | null>(null);
  const [categories, setCategories] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [racks, setRacks] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [classes, setClasses] = useState<Array<{ id: number; name: string; level?: string }>>([]);
  const [literacyPrograms, setLiteracyPrograms] = useState<Array<{ id: number; title: string; schedule_date: string }>>([]);
  const [stats, setStats] = useState<{
    total_titles: number;
    total_copies: number;
    available_copies: number;
    total_journals?: number;
    total_surveys?: number;
    today_visits?: number;
    total_visits?: number;
  } | null>(null);

  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [rackId, setRackId] = useState('');
  const [availability, setAvailability] = useState<'ALL' | 'AVAILABLE'>('ALL');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<OpacItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selectedBook, setSelectedBook] = useState<OpacItem | null>(null);
  const [activeTab, setActiveTab] = useState<OpacTabKey>(getInitialOpacTab);
  const [syncTick, setSyncTick] = useState(0);

  // Public F-07 Reading Journals state
  const [journalQuery, setJournalQuery] = useState('');
  const [journalPage, setJournalPage] = useState(1);
  const [journalItems, setJournalItems] = useState<PublicJournalItem[]>([]);
  const [journalTotal, setJournalTotal] = useState(0);
  const [journalTotalPages, setJournalTotalPages] = useState(1);
  const [loadingJournals, setLoadingJournals] = useState(false);
  const [submittingJournal, setSubmittingJournal] = useState(false);
  const [journalSuccessMsg, setJournalSuccessMsg] = useState('');
  const [journalForm, setJournalForm] = useState({
    student_name: '',
    class_name: '',
    journal_date: getTodayDateString(),
    book_title: '',
    book_author: '',
    program_id: '',
    summary: '',
    key_lesson: '',
    recommendation: '',
  });
  const journalNameInputRef = useRef<HTMLInputElement | null>(null);

  // Public F-06 Satisfaction Survey state
  const [surveySummary, setSurveySummary] = useState<PublicSurveySummary | null>(null);
  const [loadingSurveySummary, setLoadingSurveySummary] = useState(false);
  const [submittingSurvey, setSubmittingSurvey] = useState(false);
  const [surveySubmitted, setSurveySubmitted] = useState(false);
  const [surveyForm, setSurveyForm] = useState({
    respondent_role: 'Siswa',
    survey_date: getTodayDateString(),
    ease_finding_books: 4,
    staff_friendliness: 4,
    room_comfort: 4,
    collection_availability: 4,
    suggestion: '',
  });

  // Public SOP-06 Catat Kunjungan state
  const [visitSummary, setVisitSummary] = useState<PublicVisitSummary | null>(null);
  const [loadingVisitSummary, setLoadingVisitSummary] = useState(false);
  const [submittingVisit, setSubmittingVisit] = useState(false);
  const [visitSuccessMsg, setVisitSuccessMsg] = useState('');
  const [visitType, setVisitType] = useState<'INDIVIDU' | 'ROMBONGAN'>('INDIVIDU');
  const [visitMemberQuery, setVisitMemberQuery] = useState('');
  const [visitMemberResults, setVisitMemberResults] = useState<BorrowerCandidate[]>([]);
  const [searchingVisitMembers, setSearchingVisitMembers] = useState(false);
  const [selectedVisitMember, setSelectedVisitMember] = useState<BorrowerCandidate | null>(null);
  const [visitVisitorName, setVisitVisitorName] = useState('');
  const [visitGuestGender, setVisitGuestGender] = useState<'' | 'L' | 'P'>('');
  const [visitClassId, setVisitClassId] = useState('');
  const [visitGroupCount, setVisitGroupCount] = useState('25');
  const [visitPurpose, setVisitPurpose] = useState('Membaca & Mencari Referensi');

  // Direct borrow inside Detail modal (accessible directly without login)
  const [showBorrowPanel, setShowBorrowPanel] = useState(false);
  const [availableCopies, setAvailableCopies] = useState<AvailableCopyOption[]>([]);
  const [loadingCopies, setLoadingCopies] = useState(false);
  const [selectedAccession, setSelectedAccession] = useState('');
  const [borrowerQuery, setBorrowerQuery] = useState('');
  const [borrowerResults, setBorrowerResults] = useState<BorrowerCandidate[]>([]);
  const [searchingBorrowers, setSearchingBorrowers] = useState(false);
  const [selectedBorrower, setSelectedBorrower] = useState<BorrowerCandidate | null>(null);
  const [borrowNotes, setBorrowNotes] = useState('');
  const [submittingLoan, setSubmittingLoan] = useState(false);
  const [lastCompletedLoan, setLastCompletedLoan] = useState<{
    loan_code: string;
    due_date: string;
    member_name: string;
    accession_number: string;
  } | null>(null);

  const borrowerInputRef = useRef<HTMLInputElement | null>(null);
  const lastPullSeqRef = useRef<number | null>(null);
  const lastStatsSigRef = useRef<string | null>(null);

  const switchTab = (next: OpacTabKey) => {
    setActiveTab(next);
    setSyncTick((t) => t + 1);
    if (!isEmbedded && typeof window !== 'undefined') {
      const hashMap: Record<OpacTabKey, string> = {
        katalog: '#opac',
        visits: '#kunjungan',
        journals: '#jurnal',
        surveys: '#survei',
        profil: '#profil',
      };
      window.history.replaceState(null, '', hashMap[next]);
    }
  };

  useEffect(() => {
    const onUpdated = () => setSyncTick((t) => t + 1);
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  useEffect(() => {
    apiRequest<{
      profile: OpacProfile;
      categories: Array<{ id: number; code: string; name: string }>;
      racks: Array<{ id: number; code: string; name: string }>;
      classes?: Array<{ id: number; name: string; level?: string }>;
      literacy_programs?: Array<{ id: number; title: string; schedule_date: string }>;
      stats: {
        total_titles: number;
        total_copies: number;
        available_copies: number;
        total_journals?: number;
        total_surveys?: number;
        today_visits?: number;
        total_visits?: number;
      };
      pullSeq?: number;
    }>('/opac/profile?sync=1')
      .then((res) => {
        const sortedClasses = sortSchoolClasses(res.classes || []);
        setProfile(res.profile);
        setCategories(res.categories);
        setRacks(res.racks);
        setClasses(sortedClasses);
        setLiteracyPrograms(res.literacy_programs || []);
        setStats(res.stats);
        if (res.stats) {
          lastStatsSigRef.current = `${res.stats.total_titles}|${res.stats.available_copies}|${res.stats.total_journals ?? 0}|${res.stats.total_surveys ?? 0}|${res.stats.today_visits ?? 0}`;
        }
        if (typeof res.pullSeq === 'number') {
          lastPullSeqRef.current = res.pullSeq;
        }
      })
      .catch(() => {});
  }, [syncTick]);

  // Watch server Google Sheets sync even when viewing public OPAC without admin login
  useEffect(() => {
    if (isEmbedded) return;
    const checkBackgroundPull = () => {
      if (document.visibilityState !== 'visible') return;
      apiRequest<{
        pullSeq?: number;
        stats?: {
          total_titles: number;
          total_copies: number;
          available_copies: number;
          total_journals?: number;
          total_surveys?: number;
          today_visits?: number;
          total_visits?: number;
        };
      }>('/opac/profile?sync=1')
        .then((res) => {
          const seq = Number(res.pullSeq || 0);
          const nextStatsSig = res.stats
            ? `${res.stats.total_titles}|${res.stats.available_copies}|${res.stats.total_journals ?? 0}|${res.stats.total_surveys ?? 0}|${res.stats.today_visits ?? 0}`
            : null;
          const statsChanged = Boolean(
            nextStatsSig && lastStatsSigRef.current !== null && nextStatsSig !== lastStatsSigRef.current
          );
          if (res.stats && statsChanged) {
            setStats(res.stats);
          }
          if (nextStatsSig) {
            lastStatsSigRef.current = nextStatsSig;
          }
          if (lastPullSeqRef.current === null) {
            lastPullSeqRef.current = seq;
            if (statsChanged) setSyncTick((t) => t + 1);
          } else if (seq > lastPullSeqRef.current || statsChanged) {
            lastPullSeqRef.current = seq;
            setSyncTick((t) => t + 1);
          }
        })
        .catch(() => {});
    };
    const timer = window.setInterval(checkBackgroundPull, 1200);
    window.addEventListener('focus', checkBackgroundPull);
    document.addEventListener('visibilitychange', checkBackgroundPull);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkBackgroundPull);
      document.removeEventListener('visibilitychange', checkBackgroundPull);
    };
  }, [isEmbedded]);

  // Load Public Reading Journals (F-07)
  useEffect(() => {
    let active = true;
    setLoadingJournals(true);
    const params = new URLSearchParams();
    if (journalQuery.trim()) params.set('q', journalQuery.trim());
    params.set('page', String(journalPage));
    params.set('limit', '10');

    apiRequest<{ items: PublicJournalItem[]; total: number; totalPages: number }>(
      `/opac/journals?${params.toString()}`
    )
      .then((res) => {
        if (!active) return;
        setJournalItems(res.items);
        setJournalTotal(res.total);
        setJournalTotalPages(res.totalPages);
      })
      .catch(() => {
        if (!active) return;
        setJournalItems([]);
      })
      .finally(() => {
        if (active) setLoadingJournals(false);
      });

    return () => {
      active = false;
    };
  }, [journalQuery, journalPage, syncTick]);

  // Load Public Satisfaction Survey Summary (F-06)
  useEffect(() => {
    let active = true;
    setLoadingSurveySummary(true);
    apiRequest<PublicSurveySummary>('/opac/surveys/summary?sync=1')
      .then((res) => {
        if (active) setSurveySummary(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingSurveySummary(false);
      });
    return () => {
      active = false;
    };
  }, [syncTick]);

  // Load Public Visits Aggregate Summary (SOP-06)
  useEffect(() => {
    let active = true;
    setLoadingVisitSummary(true);
    apiRequest<PublicVisitSummary>('/opac/visits/summary')
      .then((res) => {
        if (active) setVisitSummary(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingVisitSummary(false);
      });
    return () => {
      active = false;
    };
  }, [syncTick]);

  // Search member candidates inside Public Catat Kunjungan form (>= 3 chars)
  useEffect(() => {
    const trimmed = visitMemberQuery.trim();
    if (activeTab !== 'visits' || visitType !== 'INDIVIDU' || trimmed.length < 3 || selectedVisitMember) {
      setVisitMemberResults([]);
      setSearchingVisitMembers(false);
      return;
    }

    let active = true;
    setSearchingVisitMembers(true);
    const timer = window.setTimeout(() => {
      apiRequest<{ items: BorrowerCandidate[] }>(
        `/opac/borrower-lookup?q=${encodeURIComponent(trimmed)}`
      )
        .then((res) => {
          if (active) setVisitMemberResults(res.items);
        })
        .catch(() => {
          if (active) setVisitMemberResults([]);
        })
        .finally(() => {
          if (active) setSearchingVisitMembers(false);
        });
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [visitMemberQuery, activeTab, visitType, selectedVisitMember]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (categoryId) params.set('category_id', categoryId);
    if (rackId) params.set('rack_id', rackId);
    params.set('availability', availability);
    params.set('page', String(page));
    params.set('limit', '12');

    apiRequest<{ items: OpacItem[]; total: number; totalPages: number }>(`/opac/search?${params.toString()}`)
      .then((res) => {
        if (!active) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
        if (selectedBook) {
          const refreshed = res.items.find((b) => b.id === selectedBook.id);
          if (refreshed) setSelectedBook(refreshed);
        }
      })
      .catch(() => {
        if (!active) return;
        setItems([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [q, categoryId, rackId, availability, page, syncTick]);

  // Restore book Detail + Borrow panel seamlessly after quick staff login from public OPAC
  useEffect(() => {
    if (!initialOpenBookId || items.length === 0) return;
    const found = items.find((b) => b.id === initialOpenBookId);
    if (found) {
      setSelectedBook(found);
      setShowBorrowPanel(true);
      onInitialBookHandled?.();
    }
  }, [initialOpenBookId, items, onInitialBookHandled]);

  // Load available physical copies immediately when Borrow panel opens (no login required)
  useEffect(() => {
    if (!selectedBook || !showBorrowPanel) {
      setAvailableCopies([]);
      setSelectedAccession('');
      return;
    }

    let active = true;
    setLoadingCopies(true);
    apiRequest<{ items: AvailableCopyOption[] }>(`/opac/titles/${selectedBook.id}/copies`)
      .then((res) => {
        if (!active) return;
        setAvailableCopies(res.items);
        setSelectedAccession(res.items[0]?.accession_number || '');
      })
      .catch(() => {
        if (!active) return;
        setAvailableCopies([]);
        setSelectedAccession('');
      })
      .finally(() => {
        if (active) setLoadingCopies(false);
      });

    return () => {
      active = false;
    };
  }, [selectedBook?.id, showBorrowPanel, syncTick]);

  // Auto-focus borrower search input when panel opens
  useEffect(() => {
    if (showBorrowPanel) {
      const t = window.setTimeout(() => borrowerInputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
  }, [showBorrowPanel]);

  // Search borrower candidates once user enters >= 3 characters (no login required)
  useEffect(() => {
    const trimmed = borrowerQuery.trim();
    if (!showBorrowPanel || trimmed.length < 3) {
      setBorrowerResults([]);
      setSearchingBorrowers(false);
      return;
    }

    let active = true;
    setSearchingBorrowers(true);
    const timer = window.setTimeout(() => {
      apiRequest<{ items: BorrowerCandidate[] }>(
        `/opac/borrower-lookup?q=${encodeURIComponent(trimmed)}`
      )
        .then((res) => {
          if (active) setBorrowerResults(res.items);
        })
        .catch(() => {
          if (active) setBorrowerResults([]);
        })
        .finally(() => {
          if (active) setSearchingBorrowers(false);
        });
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [borrowerQuery, showBorrowPanel]);

  const openBookDetail = (book: OpacItem) => {
    setSelectedBook(book);
    setShowBorrowPanel(false);
    setBorrowerQuery('');
    setBorrowerResults([]);
    setSelectedBorrower(null);
    setBorrowNotes('');
    setLastCompletedLoan(null);
  };

  const closeBookDetail = () => {
    setSelectedBook(null);
    setShowBorrowPanel(false);
    setSelectedBorrower(null);
    setBorrowerQuery('');
    setBorrowerResults([]);
    setLastCompletedLoan(null);
  };

  const handleDirectBorrow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBook || !selectedBorrower || !selectedAccession) return;
    setSubmittingLoan(true);
    try {
      const res = await apiRequest<{
        loan: LoanRecord;
        sheetsSync?: { connected?: boolean; synced?: boolean; queued?: boolean; background?: boolean; reason?: string };
      }>('/opac/borrow', {
        method: 'POST',
        json: {
          member_number: selectedBorrower.member_number,
          accession_number: selectedAccession,
          notes: borrowNotes.trim(),
        },
      });
      setLastCompletedLoan({
        loan_code: res.loan.loan_code,
        due_date: res.loan.due_date,
        member_name: selectedBorrower.full_name,
        accession_number: selectedAccession,
      });
      const baseMsg = `Berhasil dipinjam oleh ${selectedBorrower.full_name} (${res.loan.loan_code}). Jatuh tempo: ${res.loan.due_date}.`;
      if (res.sheetsSync?.connected && res.sheetsSync.synced) {
        showToast(`${baseMsg} Tersimpan ke Spreadsheet.`);
      } else if (res.sheetsSync?.connected && res.sheetsSync.background) {
        showToast(`${baseMsg} Sedang disinkronkan ke Spreadsheet.`);
      } else if (res.sheetsSync?.connected && !res.sheetsSync.synced) {
        showToast(
          `${baseMsg} Menunggu sinkronisasi Spreadsheet${res.sheetsSync.reason ? `: ${res.sheetsSync.reason}` : '.'}`,
          'info'
        );
      } else {
        showToast(baseMsg);
      }
      setSelectedBorrower(null);
      setBorrowerQuery('');
      setBorrowerResults([]);
      setBorrowNotes('');
      const borrowedTitleId = selectedBook.id;
      const borrowedAcc = selectedAccession;
      setSelectedBook((prev) =>
        prev
          ? {
              ...prev,
              available_copies: Math.max(0, prev.available_copies - 1),
            }
          : prev
      );
      setItems((prev) =>
        prev.map((item) =>
          item.id === borrowedTitleId
            ? { ...item, available_copies: Math.max(0, item.available_copies - 1) }
            : item
        )
      );
      setAvailableCopies((prev) => {
        const next = prev.filter((c) => c.accession_number !== borrowedAcc);
        setSelectedAccession(next[0]?.accession_number || '');
        return next;
      });
      setStats((prev) =>
        prev
          ? {
              ...prev,
              available_copies: Math.max(0, prev.available_copies - 1),
            }
          : prev
      );
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'opac-borrow' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memproses peminjaman.', 'error');
    } finally {
      setSubmittingLoan(false);
    }
  };

  const isBorrowerAllowedForBook = (b: BorrowerCandidate) => {
    if (!b.eligible) return { ok: false, reason: b.ineligible_reason };
    if (selectedBook?.is_reference_only === 1 && b.can_borrow_reference !== 1) {
      return { ok: false, reason: 'Buku referensi tidak dapat dipinjam bawa pulang oleh jenis anggota ini' };
    }
    return { ok: true, reason: '' };
  };

  const openJournalForBook = (book: OpacItem) => {
    setJournalForm((prev) => ({
      ...prev,
      book_title: book.title,
      book_author: book.author || '',
      journal_date: getTodayDateString(),
    }));
    setJournalSuccessMsg('');
    closeBookDetail();
    switchTab('journals');
    window.setTimeout(() => {
      journalNameInputRef.current?.focus();
    }, 80);
  };

  const handlePublicJournalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingJournal(true);
    setJournalSuccessMsg('');
    try {
      await apiRequest('/opac/journals', {
        method: 'POST',
        json: {
          student_name: journalForm.student_name.trim(),
          class_name: journalForm.class_name.trim(),
          journal_date: journalForm.journal_date,
          book_title: journalForm.book_title.trim(),
          book_author: journalForm.book_author.trim(),
          program_id: journalForm.program_id ? Number(journalForm.program_id) : null,
          summary: journalForm.summary.trim(),
          key_lesson: journalForm.key_lesson.trim(),
          recommendation: journalForm.recommendation.trim(),
        },
      });
      showToast('Jurnal membaca / resensi (F-07) berhasil dikirim. Terima kasih!');
      setJournalSuccessMsg(
        `Resensi buku "${journalForm.book_title.trim()}" oleh ${journalForm.student_name.trim()} telah tercatat di Perpustakaan.`
      );
      setJournalForm({
        student_name: '',
        class_name: '',
        journal_date: getTodayDateString(),
        book_title: '',
        book_author: '',
        program_id: '',
        summary: '',
        key_lesson: '',
        recommendation: '',
      });
      setJournalPage(1);
      setSyncTick((t) => t + 1);
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'opac-journal' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengirim jurnal membaca.', 'error');
    } finally {
      setSubmittingJournal(false);
    }
  };

  const handlePublicSurveySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingSurvey(true);
    try {
      const res = await apiRequest<{ id: number; summary: PublicSurveySummary }>('/opac/surveys', {
        method: 'POST',
        json: {
          respondent_role: surveyForm.respondent_role,
          survey_date: surveyForm.survey_date,
          ease_finding_books: surveyForm.ease_finding_books,
          staff_friendliness: surveyForm.staff_friendliness,
          room_comfort: surveyForm.room_comfort,
          collection_availability: surveyForm.collection_availability,
          suggestion: surveyForm.suggestion.trim(),
        },
      });
      if (res.summary) {
        setSurveySummary(res.summary);
      }
      setSurveySubmitted(true);
      setSurveyForm({
        respondent_role: 'Siswa',
        survey_date: getTodayDateString(),
        ease_finding_books: 4,
        staff_friendliness: 4,
        room_comfort: 4,
        collection_availability: 4,
        suggestion: '',
      });
      showToast('Terima kasih! Survei kepuasan (F-06) Anda telah tercatat.');
      setSyncTick((t) => t + 1);
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'opac-survey' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengirim survei kepuasan.', 'error');
    } finally {
      setSubmittingSurvey(false);
    }
  };

  const handlePublicVisitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingVisit(true);
    setVisitSuccessMsg('');
    try {
      const effectiveClassId =
        visitType === 'ROMBONGAN'
          ? Number(visitClassId || classes[0]?.id || 0) || null
          : visitClassId
          ? Number(visitClassId)
          : null;

      const res = await apiRequest<{
        id: number;
        visit: {
          visitor_name: string;
          class_name_snapshot: string;
          group_count: number;
          purpose: string;
          visit_time: string;
        };
        summary: PublicVisitSummary;
      }>('/opac/visits', {
        method: 'POST',
        json: {
          visit_type: visitType,
          member_number: visitType === 'INDIVIDU' && selectedVisitMember ? selectedVisitMember.member_number : '',
          visitor_name:
            visitType === 'INDIVIDU'
              ? selectedVisitMember
                ? selectedVisitMember.full_name
                : visitVisitorName.trim()
              : visitVisitorName.trim(),
          gender: visitType === 'INDIVIDU' && !selectedVisitMember ? visitGuestGender : '',
          class_id: selectedVisitMember ? null : effectiveClassId,
          group_count: visitType === 'ROMBONGAN' ? Math.max(1, Number(visitGroupCount) || 1) : 1,
          purpose: visitPurpose.trim() || 'Membaca & Mencari Referensi',
        },
      });

      if (res.summary) {
        setVisitSummary(res.summary);
      }
      const labelKelas = res.visit.class_name_snapshot ? ` (${res.visit.class_name_snapshot})` : '';
      const labelJumlah = res.visit.group_count > 1 ? ` · ${res.visit.group_count} orang` : '';
      setVisitSuccessMsg(
        `Kunjungan ${res.visit.visitor_name}${labelKelas}${labelJumlah} pukul ${res.visit.visit_time} untuk "${res.visit.purpose}" telah tercatat.`
      );
      showToast('Terima kasih! Kunjungan perpustakaan berhasil dicatat.');
      setSelectedVisitMember(null);
      setVisitMemberQuery('');
      setVisitMemberResults([]);
      setVisitVisitorName('');
      setVisitGuestGender('');
      setSyncTick((t) => t + 1);
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'opac-visit' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencatat kunjungan.', 'error');
    } finally {
      setSubmittingVisit(false);
    }
  };

  const getSatisfactionLabel = (avg: number) => {
    if (avg >= 3.5) return 'Sangat Baik';
    if (avg >= 2.75) return 'Baik';
    if (avg >= 2.0) return 'Cukup';
    if (avg > 0) return 'Perlu Peningkatan';
    return 'Belum Ada Data';
  };

  const content = (
    <div className="space-y-8">
      {/* Hero & Search Banner */}
      <section className="rounded-xl bg-white border border-slate-200 p-6 sm:p-8">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="max-w-2xl flex items-start gap-4">
            <img
              src={profile?.logo_data_url || DEFAULT_LIBRARY_LOGO_URL}
              alt="Logo Perpustakaan SMP IT Al Bashiroh Turen"
              className="hidden sm:block w-20 h-20 rounded-xl object-contain bg-white border border-slate-100 p-1 shrink-0 shadow-sm"
            />
            <div>
              <p className="text-xs font-medium text-emerald-700 tracking-wide">
                Katalog Publik Terbuka (OPAC) · {profile?.nama_sekolah || 'SMP IT Al Bashiroh Turen'}
              </p>
              <h2 className="mt-2 text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight text-balance">
                {profile?.nama_perpustakaan || 'Perpustakaan SMP IT Al Bashiroh Turen'}
              </h2>
              <p className="mt-2 text-sm sm:text-base text-slate-600 leading-relaxed">
                Telusuri ketersediaan buku, lokasi rak, nomor klasifikasi DDC, dan informasi layanan perpustakaan secara cepat.
              </p>
            </div>
          </div>
          {stats && (
            <div className="flex flex-wrap items-center gap-6 pt-2 lg:pt-0 text-sm">
              <div>
                <div className="text-xs text-slate-500">Judul Koleksi</div>
                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">{stats.total_titles}</div>
              </div>
              <div className="h-8 w-px bg-slate-200" aria-hidden="true" />
              <div>
                <div className="text-xs text-slate-500">Siap Dipinjam</div>
                <div className="text-xl font-bold font-mono tabular-nums text-emerald-700">{stats.available_copies}</div>
              </div>
              <div className="h-8 w-px bg-slate-200" aria-hidden="true" />
              <div>
                <div className="text-xs text-slate-500">Kunjungan Hari Ini</div>
                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                  {visitSummary?.today_visitors ?? stats.today_visits ?? 0}
                </div>
              </div>
              <div className="h-8 w-px bg-slate-200" aria-hidden="true" />
              <div>
                <div className="text-xs text-slate-500">Resensi (F-07)</div>
                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                  {stats.total_journals ?? journalTotal}
                </div>
              </div>
              <div className="h-8 w-px bg-slate-200" aria-hidden="true" />
              <div>
                <div className="text-xs text-slate-500">Survei (F-06)</div>
                <div className="text-xl font-bold font-mono tabular-nums text-slate-900">
                  {stats.total_surveys ?? surveySummary?.total_responses ?? 0}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Navigation Segmented Tabs */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-5">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => switchTab('katalog')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'katalog' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pencarian Koleksi
            </button>
            <button
              type="button"
              onClick={() => switchTab('visits')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                activeTab === 'visits' ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Footprints className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Catat Kunjungan</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('journals')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                activeTab === 'journals' ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PenLine className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Jurnal Membaca (F-07)</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('surveys')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                activeTab === 'surveys' ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ClipboardCheck className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Survei Kepuasan (F-06)</span>
            </button>
            <button
              type="button"
              onClick={() => switchTab('profil')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'profil' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Profil & Tata Tertib
            </button>
          </div>
          {profile?.jam_layanan && (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Clock className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>Jam Layanan: {profile.jam_layanan}</span>
            </div>
          )}
        </div>
      </section>

      {activeTab === 'katalog' ? (
        <section className="space-y-6">
          {/* Search & Filters */}
          <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-5 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Cari judul, pengarang, subjek, ISBN, atau DDC..."
                  aria-label="Cari koleksi perpustakaan"
                  className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                />
              </div>

              <div className="md:col-span-3">
                <select
                  value={categoryId}
                  onChange={(e) => {
                    setCategoryId(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter kategori"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  <option value="">Semua Kategori / Subjek</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <select
                  value={rackId}
                  onChange={(e) => {
                    setRackId(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter lokasi rak"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  <option value="">Semua Rak</option>
                  {racks.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} · {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <select
                  value={availability}
                  onChange={(e) => {
                    setAvailability(e.target.value as 'ALL' | 'AVAILABLE');
                    setPage(1);
                  }}
                  aria-label="Filter ketersediaan"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  <option value="ALL">Semua Status</option>
                  <option value="AVAILABLE">Tersedia Saja</option>
                </select>
              </div>
            </div>
          </div>

          {/* Results */}
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="h-44 rounded-xl bg-white border border-slate-200 p-5 animate-pulse">
                  <div className="h-4 bg-slate-200 rounded w-3/4 mb-3" />
                  <div className="h-3 bg-slate-100 rounded w-1/2 mb-4" />
                  <div className="h-3 bg-slate-100 rounded w-full mb-2" />
                  <div className="h-3 bg-slate-100 rounded w-2/3" />
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl bg-white border border-slate-200 p-10 text-center">
              <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" aria-hidden="true" />
              <h3 className="text-base font-semibold text-slate-900">Koleksi tidak ditemukan</h3>
              <p className="mt-1 text-sm text-slate-500">
                Belum ada judul koleksi yang cocok dengan kata kunci atau filter yang dipilih.
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Menampilkan {items.length} dari {total} judul koleksi</span>
                <span>Halaman {page} dari {totalPages}</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {items.map((book) => (
                  <article
                    key={book.id}
                    className="rounded-xl bg-white border border-slate-200 p-5 flex flex-col justify-between hover:border-slate-300 transition-colors"
                  >
                    <div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span>{book.category_name || 'Umum'}</span>
                        {book.ddc_class && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">DDC {book.ddc_class}</span>
                          </>
                        )}
                        {book.is_reference_only === 1 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-700 font-medium">Baca di Tempat</span>
                          </>
                        )}
                      </div>

                      <h3 className="mt-2 text-base font-semibold text-slate-900 leading-snug line-clamp-2">
                        {book.title}
                      </h3>
                      <p className="mt-1 text-sm text-slate-600 truncate">
                        {book.author || 'Pengarang tidak tercatat'}
                      </p>

                      <div className="mt-3 text-xs text-slate-500 space-y-1">
                        {book.publisher && (
                          <div className="truncate">
                            Penerbit: {book.publisher} {book.publish_year ? `(${book.publish_year})` : ''}
                          </div>
                        )}
                        {book.rack_locations && (
                          <div className="flex items-center gap-1.5 truncate">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                            <span className="truncate">{book.rack_locations}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 pt-3.5 border-t border-slate-100 flex items-center justify-between gap-2">
                      <div>
                        <StatusText
                          status={book.available_copies > 0 ? 'TERSEDIA' : 'DIPINJAM'}
                          customLabel={
                            book.available_copies > 0
                              ? `Tersedia ${book.available_copies} dari ${book.total_copies}`
                              : `Sedang dipinjam (${book.total_copies} eks)`
                          }
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => openBookDetail(book)}
                        className="text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <span>Detail</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>Sebelumnya</span>
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <span>Berikutnya</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      ) : activeTab === 'visits' ? (
        /* Public SOP-06 Catat Kunjungan Perpustakaan */
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Submission Form */}
          <div className="lg:col-span-7 rounded-xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-emerald-700">Layanan Mandiri Publik · SOP-06</div>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">Catat Kunjungan Perpustakaan</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Silakan isi daftar hadir kunjungan saat memasuki perpustakaan tanpa perlu login petugas.
                </p>
              </div>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start shrink-0">
                <button
                  type="button"
                  onClick={() => setVisitType('INDIVIDU')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    visitType === 'INDIVIDU' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Individu
                </button>
                <button
                  type="button"
                  onClick={() => setVisitType('ROMBONGAN')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    visitType === 'ROMBONGAN' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Rombongan / Kelas
                </button>
              </div>
            </div>

            {visitSuccessMsg && (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-semibold">Kunjungan Tercatat!</div>
                  <div className="mt-0.5">{visitSuccessMsg}</div>
                </div>
              </div>
            )}

            <form onSubmit={handlePublicVisitSubmit} className="space-y-4 text-sm">
              {visitType === 'INDIVIDU' ? (
                <div className="space-y-4">
                  {/* Option A: Search registered member */}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Cari Data Anggota (ketik minimal 3 huruf nama atau nomor anggota)
                    </label>
                    {selectedVisitMember ? (
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-semibold text-emerald-950 flex items-center gap-1.5">
                            <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                            <span>{selectedVisitMember.full_name}</span>
                          </div>
                          <div className="text-emerald-800 font-mono mt-0.5">
                            {selectedVisitMember.member_number} ·{' '}
                            {selectedVisitMember.class_name || selectedVisitMember.member_type_name}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedVisitMember(null);
                            setVisitMemberQuery('');
                            setVisitMemberResults([]);
                          }}
                          className="text-xs font-medium text-emerald-800 hover:underline shrink-0"
                        >
                          Ganti
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search
                            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={visitMemberQuery}
                            onChange={(e) => setVisitMemberQuery(e.target.value)}
                            placeholder="Ketik nama atau nomor anggota (opsional)..."
                            aria-label="Cari anggota untuk catat kunjungan"
                            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                        </div>

                        {visitMemberQuery.trim().length > 0 && visitMemberQuery.trim().length < 3 && (
                          <p className="text-[11px] text-slate-500">
                            Ketik {3 - visitMemberQuery.trim().length} huruf lagi untuk menampilkan daftar anggota...
                          </p>
                        )}

                        {visitMemberQuery.trim().length >= 3 && (
                          <div className="rounded-lg border border-slate-200 bg-white max-h-44 overflow-y-auto divide-y divide-slate-100 text-xs">
                            {searchingVisitMembers ? (
                              <div className="px-3 py-2.5 text-slate-500">Mencari anggota...</div>
                            ) : visitMemberResults.length === 0 ? (
                              <div className="px-3 py-2.5 text-slate-500">
                                Tidak ditemukan anggota dengan kata kunci "{visitMemberQuery.trim()}". Anda dapat langsung mengisi Nama Pengunjung di bawah.
                              </div>
                            ) : (
                              visitMemberResults.map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedVisitMember(m);
                                    setVisitMemberResults([]);
                                  }}
                                  className="w-full px-3 py-2.5 text-left hover:bg-emerald-50/70 flex items-center justify-between gap-2 transition-colors"
                                >
                                  <div className="min-w-0">
                                    <div className="font-semibold text-slate-900 truncate">{m.full_name}</div>
                                    <div className="text-[11px] text-slate-500 font-mono truncate">
                                      {m.member_number} · {m.class_name || m.member_type_name}
                                    </div>
                                  </div>
                                  <span className="text-[11px] font-medium text-emerald-700 shrink-0">Pilih →</span>
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Option B: Manual Name + Gender + Class (for guests, UMUM, or quick entry) */}
                  {!selectedVisitMember && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-1 border-t border-slate-100">
                      <div className="sm:col-span-5">
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Nama Pengunjung <span className="text-red-600">*</span>
                        </label>
                        <input
                          required={!selectedVisitMember}
                          value={visitVisitorName}
                          onChange={(e) => setVisitVisitorName(e.target.value)}
                          placeholder="Nama lengkap siswa / guru / tamu"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-xs font-medium text-slate-700 mb-1">Jenis Kelamin</label>
                        <select
                          value={visitGuestGender}
                          onChange={(e) => setVisitGuestGender(e.target.value as '' | 'L' | 'P')}
                          aria-label="Jenis kelamin pengunjung"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        >
                          <option value="">-- L / P --</option>
                          <option value="L">L (Putra / Laki-laki)</option>
                          <option value="P">P (Putri / Perempuan)</option>
                        </select>
                      </div>
                      <div className="sm:col-span-4">
                        <label className="block text-xs font-medium text-slate-700 mb-1">Kelas / Kategori</label>
                        <select
                          value={visitClassId}
                          onChange={(e) => setVisitClassId(e.target.value)}
                          aria-label="Kelas atau kategori pengunjung"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        >
                          <option value="">-- Pilih Kelas / Umum --</option>
                          {classes.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Kelas / Rombongan <span className="text-red-600">*</span>
                    </label>
                    <select
                      required
                      value={visitClassId || (classes[0]?.id ? String(classes[0].id) : '')}
                      onChange={(e) => setVisitClassId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    >
                      {classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Jumlah Pengunjung Hadir <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      required
                      value={visitGroupCount}
                      onChange={(e) => setVisitGroupCount(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Guru Pendamping / Ket.</label>
                    <input
                      value={visitVisitorName}
                      onChange={(e) => setVisitVisitorName(e.target.value)}
                      placeholder="Opsional (otomatis Rombongan)"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700">Tujuan Kunjungan</label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    'Membaca & Mencari Referensi',
                    'Peminjaman Buku',
                    'Pengembalian Buku',
                    'Literasi Kelas',
                    'Tugas / Diskusi',
                  ].map((opt) => {
                    const active = visitPurpose === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setVisitPurpose(opt)}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                          active
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
                <input
                  required
                  value={visitPurpose}
                  onChange={(e) => setVisitPurpose(e.target.value)}
                  placeholder="Atau ketik tujuan kunjungan lainnya..."
                  aria-label="Tujuan kunjungan perpustakaan"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <button
                type="submit"
                disabled={submittingVisit}
                className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Footprints className="w-4 h-4" aria-hidden="true" />
                <span>{submittingVisit ? 'Menyimpan Kunjungan...' : 'Simpan Catatan Kunjungan'}</span>
              </button>
            </form>
          </div>

          {/* Public Aggregate Recap */}
          <div className="lg:col-span-5 rounded-xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-700" aria-hidden="true" />
                <h3 className="text-base font-bold text-slate-900">Rekap Kunjungan Perpustakaan</h3>
              </div>
              <span className="text-xs font-mono text-slate-500">{visitSummary?.today_date || getTodayDateString()}</span>
            </div>

            {loadingVisitSummary && !visitSummary ? (
              <div className="py-8 text-center text-xs text-slate-500">Memuat rekap kunjungan...</div>
            ) : (
              <>
                <div className="rounded-xl bg-[#0F241D] text-white p-5 grid grid-cols-2 gap-4">
                  <div>
                    <div className="text-xs text-emerald-200">Pengunjung Hari Ini</div>
                    <div className="text-3xl font-bold font-mono tabular-nums mt-1">
                      {visitSummary?.today_visitors ?? 0}
                    </div>
                    <div className="text-[11px] text-emerald-200/80 mt-0.5">
                      {visitSummary?.today_entries ?? 0} catatan hadir
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-emerald-200">Total Kunjungan</div>
                    <div className="text-3xl font-bold font-mono tabular-nums mt-1">
                      {visitSummary?.total_visitors ?? 0}
                    </div>
                    <div className="text-[11px] text-emerald-200/80 mt-0.5">akumulasi tercatat</div>
                  </div>
                </div>

                {visitSummary && visitSummary.purpose_breakdown.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700">Tujuan Kunjungan Terbanyak</div>
                    <div className="space-y-1.5 text-xs">
                      {visitSummary.purpose_breakdown.map((p) => (
                        <div
                          key={p.purpose}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-50 border border-slate-100"
                        >
                          <span className="text-slate-700 truncate pr-2">{p.purpose}</span>
                          <span className="font-mono font-semibold text-slate-900 shrink-0">
                            {p.total_visitors} orang
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700">Rekap Harian Terbaru</div>
                  {!visitSummary || visitSummary.daily_recap.length === 0 ? (
                    <div className="text-xs text-slate-500 py-3">Belum ada kunjungan tercatat.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg text-xs max-h-56 overflow-y-auto">
                      {visitSummary.daily_recap.map((d) => (
                        <div key={d.visit_date} className="px-3 py-2 flex items-center justify-between">
                          <span className="font-mono text-slate-700">{d.visit_date}</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {d.total_visitors} orang ({d.entries} entri)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 pt-2 border-t border-slate-100 leading-relaxed">
                  Catatan privasi: Halaman publik hanya menampilkan rekapitulasi jumlah pengunjung. Detail nama pengunjung hanya dapat diakses petugas perpustakaan.
                </p>
              </>
            )}
          </div>
        </section>
      ) : activeTab === 'journals' ? (
        /* Public F-07 Reading Journals & Book Reviews */
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Submission Form */}
          <div className="lg:col-span-5 rounded-xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
            <div>
              <div className="text-xs font-medium text-emerald-700">Formulir Publik F-07</div>
              <h3 className="text-lg font-bold text-slate-900 mt-0.5">Kirim Jurnal Membaca & Resensi</h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Siswa dan warga sekolah dapat langsung mencatat ringkasan bacaan serta rekomendasi buku untuk pemustaka lain.
              </p>
            </div>

            {journalSuccessMsg && (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{journalSuccessMsg}</span>
              </div>
            )}

            <form onSubmit={handlePublicJournalSubmit} className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nama Pembaca / Siswa <span className="text-red-600">*</span>
                </label>
                <input
                  ref={journalNameInputRef}
                  required
                  value={journalForm.student_name}
                  onChange={(e) => setJournalForm({ ...journalForm, student_name: e.target.value })}
                  placeholder="Nama lengkap siswa atau guru"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Kelas / Peran</label>
                  <input
                    list="opac-classes-list"
                    value={journalForm.class_name}
                    onChange={(e) => setJournalForm({ ...journalForm, class_name: e.target.value })}
                    placeholder="mis. VII-A atau Guru"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                  <datalist id="opac-classes-list">
                    {classes.map((c) => (
                      <option key={c.id} value={c.name} />
                    ))}
                    <option value="Guru / Pendidik" />
                    <option value="Staf Sekolah" />
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tanggal Membaca</label>
                  <input
                    type="date"
                    value={journalForm.journal_date}
                    onChange={(e) => setJournalForm({ ...journalForm, journal_date: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Judul Buku <span className="text-red-600">*</span>
                </label>
                <input
                  required
                  list="opac-books-list"
                  value={journalForm.book_title}
                  onChange={(e) => setJournalForm({ ...journalForm, book_title: e.target.value })}
                  placeholder="Ketik judul buku yang dibaca"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
                <datalist id="opac-books-list">
                  {items.map((b) => (
                    <option key={b.id} value={b.title} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Pengarang</label>
                  <input
                    value={journalForm.book_author}
                    onChange={(e) => setJournalForm({ ...journalForm, book_author: e.target.value })}
                    placeholder="Nama penulis buku"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                {literacyPrograms.length > 0 && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Program Literasi (Opsional)</label>
                    <select
                      value={journalForm.program_id}
                      onChange={(e) => setJournalForm({ ...journalForm, program_id: e.target.value })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    >
                      <option value="">Mandiri / Umum</option>
                      {literacyPrograms.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ringkasan / Gagasan Utama</label>
                <textarea
                  rows={3}
                  value={journalForm.summary}
                  onChange={(e) => setJournalForm({ ...journalForm, summary: e.target.value })}
                  placeholder="Tuliskan inti cerita atau informasi penting dari buku..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Pelajaran / Hal Menarik</label>
                <textarea
                  rows={2}
                  value={journalForm.key_lesson}
                  onChange={(e) => setJournalForm({ ...journalForm, key_lesson: e.target.value })}
                  placeholder="Nilai positif atau hikmah yang diperoleh..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Rekomendasi untuk Teman</label>
                <input
                  value={journalForm.recommendation}
                  onChange={(e) => setJournalForm({ ...journalForm, recommendation: e.target.value })}
                  placeholder="Contoh: Sangat cocok untuk siswa kelas VII yang suka sains"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <button
                type="submit"
                disabled={submittingJournal}
                className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>{submittingJournal ? 'Mengirim Jurnal...' : 'Kirim Jurnal Membaca (F-07)'}</span>
              </button>
            </form>
          </div>

          {/* Public Reviews Gallery */}
          <div className="lg:col-span-7 space-y-4">
            <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Galeri Resensi & Jurnal Pemustaka</h3>
                <p className="text-xs text-slate-500">Total {journalTotal} catatan bacaan tercatat</p>
              </div>
              <div className="relative sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="search"
                  value={journalQuery}
                  onChange={(e) => {
                    setJournalQuery(e.target.value);
                    setJournalPage(1);
                  }}
                  placeholder="Cari judul buku atau pembaca..."
                  aria-label="Cari jurnal membaca"
                  className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>

            {loadingJournals ? (
              <div className="space-y-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-32 rounded-xl bg-white border border-slate-200 p-5 animate-pulse">
                    <div className="h-4 bg-slate-200 rounded w-2/3 mb-3" />
                    <div className="h-3 bg-slate-100 rounded w-1/3 mb-3" />
                    <div className="h-3 bg-slate-100 rounded w-full" />
                  </div>
                ))}
              </div>
            ) : journalItems.length === 0 ? (
              <div className="rounded-xl bg-white border border-slate-200 p-10 text-center">
                <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" aria-hidden="true" />
                <h4 className="text-base font-semibold text-slate-900">Belum ada jurnal membaca</h4>
                <p className="mt-1 text-xs sm:text-sm text-slate-500">
                  Jadilah pemustaka pertama yang membagikan ringkasan atau resensi buku di sini.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {journalItems.map((j) => (
                  <article key={j.id} className="rounded-xl bg-white border border-slate-200 p-5 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h4 className="text-base font-bold text-slate-900 leading-snug">{j.book_title}</h4>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {j.book_author ? `Pengarang: ${j.book_author} · ` : ''}
                          Ditulis oleh <strong className="text-slate-700">{j.student_name}</strong>
                          {j.class_name ? ` (${j.class_name})` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs font-mono text-slate-500">{j.journal_date}</div>
                        {j.program_title && (
                          <div className="text-[11px] font-medium text-emerald-700 mt-0.5">{j.program_title}</div>
                        )}
                      </div>
                    </div>

                    {j.summary && <p className="text-sm text-slate-700 leading-relaxed">{j.summary}</p>}

                    {(j.key_lesson || j.recommendation) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100 text-xs">
                        {j.key_lesson && (
                          <div className="bg-slate-50 rounded-lg p-2.5">
                            <div className="font-semibold text-slate-700">Pelajaran / Hal Menarik</div>
                            <div className="text-slate-600 mt-0.5">{j.key_lesson}</div>
                          </div>
                        )}
                        {j.recommendation && (
                          <div className="bg-emerald-50/60 rounded-lg p-2.5">
                            <div className="font-semibold text-emerald-900">Rekomendasi</div>
                            <div className="text-emerald-800 mt-0.5">{j.recommendation}</div>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                ))}

                {journalTotalPages > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <button
                      type="button"
                      disabled={journalPage <= 1}
                      onClick={() => setJournalPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>Sebelumnya</span>
                    </button>
                    <span className="text-xs text-slate-500 px-2">
                      Halaman {journalPage} / {journalTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={journalPage >= journalTotalPages}
                      onClick={() => setJournalPage((p) => Math.min(journalTotalPages, p + 1))}
                      className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
                    >
                      <span>Berikutnya</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      ) : activeTab === 'surveys' ? (
        /* Public F-06 Satisfaction Survey */
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Survey Submission Form */}
          <div className="lg:col-span-7 rounded-xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
            <div>
              <div className="text-xs font-medium text-emerald-700">Formulir Publik F-06</div>
              <h3 className="text-lg font-bold text-slate-900 mt-0.5">Survei Kepuasan Pemustaka</h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                Bantu kami meningkatkan kualitas layanan perpustakaan dengan menilai 4 aspek berikut pada skala 1 (Kurang) hingga 4 (Sangat Baik).
              </p>
            </div>

            {surveySubmitted ? (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-6 text-center space-y-3">
                <CheckCircle2 className="w-10 h-10 text-emerald-700 mx-auto" aria-hidden="true" />
                <h4 className="text-base font-bold text-emerald-950">Terima Kasih atas Penilaian Anda!</h4>
                <p className="text-xs sm:text-sm text-emerald-800 max-w-md mx-auto leading-relaxed">
                  Masukan Anda telah tersimpan dan langsung memperbarui Indeks Kepuasan Layanan Perpustakaan.
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setSurveySubmitted(false)}
                    className="px-4 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors"
                  >
                    Isi Survei Pemustaka Lainnya
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handlePublicSurveySubmit} className="space-y-4 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Peran Pemustaka</label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {['Siswa', 'Guru', 'Staf', 'Umum'].map((roleOpt) => {
                        const active = surveyForm.respondent_role === roleOpt;
                        return (
                          <button
                            key={roleOpt}
                            type="button"
                            onClick={() => setSurveyForm({ ...surveyForm, respondent_role: roleOpt })}
                            aria-pressed={active}
                            className={`py-2 px-2.5 text-xs font-medium rounded-lg border transition-colors ${
                              active
                                ? 'bg-emerald-700 text-white border-emerald-700'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {roleOpt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Tanggal Survei</label>
                    <input
                      type="date"
                      value={surveyForm.survey_date}
                      onChange={(e) => setSurveyForm({ ...surveyForm, survey_date: e.target.value })}
                      className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                {/* 4 Rating Questions */}
                <div className="space-y-3 pt-1">
                  {(
                    [
                      { key: 'ease_finding_books', label: '1. Kemudahan Menemukan Buku & Koleksi' },
                      { key: 'staff_friendliness', label: '2. Keramahan & Kecepatan Layanan Petugas' },
                      { key: 'room_comfort', label: '3. Kenyamanan, Kebersihan & Tata Ruang' },
                      { key: 'collection_availability', label: '4. Ketersediaan & Kesesuaian Koleksi' },
                    ] as const
                  ).map((item) => {
                    const currentVal = surveyForm[item.key];
                    return (
                      <div key={item.key} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2">
                        <div className="text-xs sm:text-sm font-medium text-slate-800">{item.label}</div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {SURVEY_SCALE_LABELS.map((opt) => {
                            const selected = currentVal === opt.score;
                            return (
                              <button
                                key={opt.score}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setSurveyForm({ ...surveyForm, [item.key]: opt.score })}
                                className={`py-2 px-2.5 text-xs font-medium rounded-lg border transition-colors ${
                                  selected
                                    ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm'
                                    : 'bg-white text-slate-700 border-slate-300 hover:border-emerald-400'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Saran, Usulan Buku, atau Masukan Layanan (Opsional)
                  </label>
                  <textarea
                    rows={3}
                    value={surveyForm.suggestion}
                    onChange={(e) => setSurveyForm({ ...surveyForm, suggestion: e.target.value })}
                    placeholder="Tuliskan saran perbaikan atau judul buku yang diharapkan tersedia..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingSurvey}
                  className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
                  <span>{submittingSurvey ? 'Menyimpan Survei...' : 'Kirim Survei Kepuasan (F-06)'}</span>
                </button>
              </form>
            )}
          </div>

          {/* Public Aggregate Summary */}
          <div className="lg:col-span-5 rounded-xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-emerald-700" aria-hidden="true" />
                <h3 className="text-base font-bold text-slate-900">Indeks Kepuasan Layanan</h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {surveySummary?.total_responses ?? 0} responden
              </span>
            </div>

            {loadingSurveySummary && !surveySummary ? (
              <div className="py-8 text-center text-xs text-slate-500">Memuat ringkasan survei...</div>
            ) : (
              <>
                <div className="rounded-xl bg-[#0F241D] text-white p-5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs text-emerald-200">Rata-Rata Kepuasan Keseluruhan</div>
                    <div className="text-3xl font-bold font-mono tabular-nums mt-1">
                      {(surveySummary?.overall_avg ?? 0).toFixed(2)}
                      <span className="text-sm font-normal text-emerald-200"> / 4.00</span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-emerald-200">Predikat</div>
                    <div className="text-base font-semibold text-white mt-1">
                      {getSatisfactionLabel(surveySummary?.overall_avg ?? 0)}
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  {(
                    [
                      { label: 'Kemudahan Menemukan Buku', val: surveySummary?.avg_ease_finding_books ?? 0 },
                      { label: 'Keramahan & Layanan Petugas', val: surveySummary?.avg_staff_friendliness ?? 0 },
                      { label: 'Kenyamanan Ruang & Fasilitas', val: surveySummary?.avg_room_comfort ?? 0 },
                      { label: 'Ketersediaan Koleksi', val: surveySummary?.avg_collection_availability ?? 0 },
                    ] as const
                  ).map((metric) => {
                    const pct = Math.min(100, Math.max(0, (metric.val / 4) * 100));
                    return (
                      <div key={metric.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-700 font-medium">{metric.label}</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {metric.val.toFixed(2)} / 4
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-emerald-600 rounded-full transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {surveySummary && surveySummary.role_breakdown.length > 0 && (
                  <div className="pt-3 border-t border-slate-100">
                    <div className="text-xs font-medium text-slate-700 mb-2">Sebaran Responden</div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {surveySummary.role_breakdown.map((r) => (
                        <div
                          key={r.respondent_role}
                          className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-100"
                        >
                          <span className="text-slate-600">{r.respondent_role}</span>
                          <span className="font-mono font-semibold text-slate-900">{r.total}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <p className="text-[11px] text-slate-500 pt-2 border-t border-slate-100 leading-relaxed">
                  Catatan privasi: Saran tertulis yang dikirimkan pemustaka hanya dapat ditinjau oleh Kepala Perpustakaan dan Petugas sebagai bahan evaluasi internal.
                </p>
              </>
            )}
          </div>
        </section>
      ) : (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl bg-white border border-slate-200 p-6 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">Identitas & Visi Misi</h3>
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Alamat Sekolah</dt>
                <dd className="font-medium text-slate-800 mt-0.5">{profile?.alamat}</dd>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <dt className="text-xs text-slate-500">Kepala Sekolah</dt>
                  <dd className="font-medium text-slate-800 mt-0.5">{profile?.kepala_sekolah}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Kepala Perpustakaan</dt>
                  <dd className="font-medium text-slate-800 mt-0.5">{profile?.kepala_perpustakaan}</dd>
                </div>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Visi</dt>
                <dd className="text-slate-700 mt-0.5 leading-relaxed">{profile?.visi}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Misi</dt>
                <dd className="text-slate-700 mt-0.5 whitespace-pre-line leading-relaxed">{profile?.misi}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl bg-white border border-slate-200 p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-700" aria-hidden="true" />
              <h3 className="text-lg font-semibold text-slate-900">Tata Tertib Pemustaka</h3>
            </div>
            <div className="text-sm text-slate-700 whitespace-pre-line leading-relaxed">
              {profile?.tata_tertib}
            </div>
            <p className="text-xs text-slate-500 pt-2 border-t border-slate-100">
              Catatan privasi: OPAC hanya menampilkan informasi bibliografis dan ketersediaan koleksi. Data pribadi peminjam dilindungi dan hanya dapat diakses petugas berwenang.
            </p>
          </div>
        </section>
      )}

      {/* Detail & Direct Borrow Modal */}
      {selectedBook && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-xs text-slate-500">
                  {selectedBook.category_name || 'Umum'} · DDC {selectedBook.ddc_class || '-'}
                </div>
                <h3 className="mt-1 text-lg font-bold text-slate-900">{selectedBook.title}</h3>
                <p className="text-sm text-slate-600">{selectedBook.author || 'Pengarang tidak tercatat'}</p>
              </div>
              <button
                type="button"
                onClick={closeBookDetail}
                className="text-sm text-slate-500 hover:text-slate-800 px-2 py-1 rounded"
              >
                Tutup
              </button>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-sm border-y border-slate-100 py-4">
              <div>
                <dt className="text-xs text-slate-500">ISBN</dt>
                <dd className="font-mono text-slate-800">{selectedBook.isbn || '-'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Penerbit / Tahun</dt>
                <dd className="text-slate-800">
                  {selectedBook.publisher || '-'} {selectedBook.publish_year ? `(${selectedBook.publish_year})` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Subjek</dt>
                <dd className="text-slate-800">{selectedBook.subject || '-'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Lokasi Rak</dt>
                <dd className="text-slate-800">{selectedBook.rack_locations || '-'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Status Ketersediaan</dt>
                <dd className="mt-0.5">
                  <StatusText
                    status={selectedBook.available_copies > 0 ? 'TERSEDIA' : 'DIPINJAM'}
                    customLabel={`${selectedBook.available_copies} tersedia dari ${selectedBook.total_copies} eksemplar`}
                  />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Ketentuan Pinjam</dt>
                <dd className="text-slate-800">
                  {selectedBook.is_reference_only === 1 ? 'Referensi (Baca di tempat)' : 'Dapat dipinjam sesuai kuota anggota'}
                </dd>
              </div>
            </dl>

            {selectedBook.description && (
              <p className="text-sm text-slate-600 leading-relaxed">{selectedBook.description}</p>
            )}

            {/* Action Bar inside Detail Modal */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowBorrowPanel((v) => !v);
                    setLastCompletedLoan(null);
                  }}
                  disabled={selectedBook.available_copies <= 0 && !showBorrowPanel}
                  className="px-4 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-2 transition-colors"
                >
                  <BookPlus className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {showBorrowPanel
                      ? 'Sembunyikan Form Pinjam'
                      : selectedBook.available_copies > 0
                      ? 'Pinjam Buku Ini'
                      : 'Stok Sedang Dipinjam Semua'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => openJournalForBook(selectedBook)}
                  className="px-3.5 py-2 text-xs sm:text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 inline-flex items-center gap-1.5 transition-colors"
                >
                  <PenLine className="w-4 h-4" aria-hidden="true" />
                  <span>Tulis Resensi (F-07)</span>
                </button>
              </div>

              <button
                type="button"
                onClick={closeBookDetail}
                className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Tutup
              </button>
            </div>

            {/* Direct Borrow Section */}
            {showBorrowPanel && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-900">Form Peminjaman Langsung</h4>
                  <span className="text-[11px] text-slate-500">
                    {activeUser ? (
                      <>
                        Petugas: <span className="font-medium text-slate-700">{activeUser.full_name}</span>
                      </>
                    ) : (
                      'Layanan Mandiri OPAC'
                    )}
                  </span>
                </div>

                {lastCompletedLoan && (
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                      <span>Peminjaman Berhasil Dicatat</span>
                    </div>
                    <div>
                      Peminjam: <strong>{lastCompletedLoan.member_name}</strong> · Eksemplar:{' '}
                      <span className="font-mono">{lastCompletedLoan.accession_number}</span>
                    </div>
                    <div>
                      Kode Transaksi: <span className="font-mono font-semibold">{lastCompletedLoan.loan_code}</span> · Jatuh
                      Tempo: <span className="font-mono font-semibold">{lastCompletedLoan.due_date}</span>
                    </div>
                  </div>
                )}

                {selectedBook.available_copies <= 0 ? (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                    Seluruh eksemplar buku ini sedang dipinjam atau belum tersedia.
                  </div>
                ) : (
                  <form onSubmit={handleDirectBorrow} className="space-y-3 text-xs">
                    {/* 1. Select Physical Copy */}
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        1. Pilih Eksemplar Tersedia
                      </label>
                      {loadingCopies ? (
                        <div className="text-slate-500 py-1.5">Memuat daftar nomor induk tersedia...</div>
                      ) : availableCopies.length === 0 ? (
                        <div className="text-amber-700 py-1.5">Tidak ada nomor induk yang berstatus TERSEDIA.</div>
                      ) : (
                        <select
                          required
                          value={selectedAccession}
                          onChange={(e) => setSelectedAccession(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white font-mono text-xs"
                        >
                          {availableCopies.map((cp) => (
                            <option key={cp.id} value={cp.accession_number}>
                              {cp.accession_number}
                              {cp.rack_code ? ` · Rak ${cp.rack_code}` : ''} ({cp.condition})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {/* 2. Search Borrower (min 3 letters) */}
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        2. Cari Nama Peminjam (minimal 3 huruf)
                      </label>
                      {selectedBorrower ? (
                        <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 flex items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 font-semibold text-emerald-950">
                              <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                              <span>{selectedBorrower.full_name}</span>
                            </div>
                            <div className="text-emerald-900 font-mono">
                              {selectedBorrower.member_number} · {selectedBorrower.class_name || selectedBorrower.member_type_name}
                            </div>
                            <div className="text-emerald-800">
                              Pinjaman aktif: {selectedBorrower.active_loans_count}/{selectedBorrower.max_loans} buku ·
                              Estimasi jatuh tempo:{' '}
                              <span className="font-mono font-semibold">{addDaysLocal(selectedBorrower.loan_days)}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedBorrower(null);
                              setBorrowerQuery('');
                              setBorrowerResults([]);
                              window.setTimeout(() => borrowerInputRef.current?.focus(), 40);
                            }}
                            className="text-xs font-medium text-emerald-800 hover:underline shrink-0"
                          >
                            Ganti
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="relative">
                            <Search
                              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
                              aria-hidden="true"
                            />
                            <input
                              ref={borrowerInputRef}
                              type="text"
                              value={borrowerQuery}
                              onChange={(e) => setBorrowerQuery(e.target.value)}
                              placeholder="Ketik minimal 3 huruf nama anggota..."
                              aria-label="Cari nama peminjam minimal 3 huruf"
                              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                            />
                          </div>

                          {borrowerQuery.trim().length > 0 && borrowerQuery.trim().length < 3 && (
                            <p className="text-[11px] text-slate-500">
                              Ketik {3 - borrowerQuery.trim().length} huruf lagi untuk memunculkan data peminjam...
                            </p>
                          )}

                          {borrowerQuery.trim().length >= 3 && (
                            <div className="rounded-lg border border-slate-200 bg-white max-h-48 overflow-y-auto divide-y divide-slate-100">
                              {searchingBorrowers ? (
                                <div className="px-3 py-2.5 text-slate-500">Mencari data peminjam...</div>
                              ) : borrowerResults.length === 0 ? (
                                <div className="px-3 py-2.5 text-slate-500">
                                  Tidak ada anggota dengan kata kunci "{borrowerQuery.trim()}".
                                </div>
                              ) : (
                                borrowerResults.map((b) => {
                                  const check = isBorrowerAllowedForBook(b);
                                  return (
                                    <button
                                      key={b.id}
                                      type="button"
                                      disabled={!check.ok}
                                      onClick={() => setSelectedBorrower(b)}
                                      className="w-full px-3 py-2.5 text-left hover:bg-emerald-50/70 disabled:opacity-60 disabled:bg-slate-50 flex items-center justify-between gap-2 transition-colors"
                                    >
                                      <div className="min-w-0">
                                        <div className="font-semibold text-slate-900 truncate">{b.full_name}</div>
                                        <div className="text-[11px] text-slate-500 font-mono truncate">
                                          {b.member_number} · {b.class_name || b.member_type_name} · Pinjam:{' '}
                                          {b.active_loans_count}/{b.max_loans}
                                        </div>
                                        {!check.ok && (
                                          <div className="text-[11px] text-red-700 flex items-center gap-1 mt-0.5">
                                            <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                                            <span>{check.reason}</span>
                                          </div>
                                        )}
                                      </div>
                                      {check.ok && (
                                        <span className="text-[11px] font-medium text-emerald-700 shrink-0">
                                          Pilih →
                                        </span>
                                      )}
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {selectedBorrower && (
                      <>
                        <div>
                          <label className="block font-medium text-slate-700 mb-1">Catatan (Opsional)</label>
                          <input
                            value={borrowNotes}
                            onChange={(e) => setBorrowNotes(e.target.value)}
                            placeholder="mis. Dipinjam lewat Katalog Publik"
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                          />
                        </div>

                        <div className="pt-1 flex justify-end">
                          <button
                            type="submit"
                            disabled={submittingLoan || !selectedAccession}
                            className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                          >
                            {submittingLoan ? 'Memproses...' : 'Proses Peminjaman Sekarang'}
                          </button>
                        </div>
                      </>
                    )}
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  if (isEmbedded) {
    return content;
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-8 py-3.5">
        <div className="max-w-[1320px] mx-auto flex items-center justify-between gap-8">
          <a
            href="#opac"
            onClick={(e) => {
              e.preventDefault();
              switchTab('katalog');
            }}
            className="flex items-center gap-2.5 text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            <img
              src={profile?.logo_data_url || DEFAULT_LIBRARY_LOGO_URL}
              alt="Logo Perpustakaan"
              className="w-9 h-9 rounded-lg object-contain bg-white border border-slate-200 p-0.5 shrink-0"
            />
            <span>SIPUS Al Bashiroh</span>
          </a>

          <nav className="hidden md:flex items-center gap-5 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => switchTab('katalog')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'katalog' ? 'text-emerald-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Katalog OPAC
            </button>
            <button
              type="button"
              onClick={() => switchTab('visits')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'visits' ? 'text-emerald-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Catat Kunjungan
            </button>
            <button
              type="button"
              onClick={() => switchTab('journals')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'journals' ? 'text-emerald-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Jurnal Membaca (F-07)
            </button>
            <button
              type="button"
              onClick={() => switchTab('surveys')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'surveys' ? 'text-emerald-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Survei Kepuasan (F-06)
            </button>
            <button
              type="button"
              onClick={() => switchTab('profil')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'profil' ? 'text-emerald-700 font-semibold' : 'hover:text-slate-900'
              }`}
            >
              Profil & Layanan
            </button>
            <a
              href="/assets/aistudio/Paket_Administrasi_Perpustakaan_Sekolah_d492a44e.pdf"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Paket Administrasi
            </a>
          </nav>

          <div className="shrink-0">
            {onRequestLogin && (
              <button
                type="button"
                onClick={onRequestLogin}
                className="px-4 py-2 text-xs sm:text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
              >
                Masuk Petugas
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-8 py-8">{content}</main>

      <footer className="border-t border-slate-200 bg-white py-5 px-4 sm:px-8 text-xs text-slate-500">
        <div className="max-w-[1320px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            <img
              src={profile?.logo_data_url || DEFAULT_LIBRARY_LOGO_URL}
              alt="Logo"
              className="w-5 h-5 object-contain"
            />
            <span>{profile?.nama_perpustakaan || 'Perpustakaan SMP IT Al Bashiroh Turen'}</span>
          </span>
          <span>Layanan OPAC Publik · Privasi Data Pemustaka Terlindungi</span>
        </div>
      </footer>
    </div>
  );
}
