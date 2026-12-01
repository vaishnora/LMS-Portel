import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowRight, ArrowUp, Award, Bell, BookOpen, Check, ChevronDown, CircleHelp,
  ClipboardCheck, CreditCard, FileText, GraduationCap, LayoutDashboard, Sparkles,
  Copy, Download, KeyRound, LogOut, Menu, MoreVertical, Pencil, Plus, Search, Settings, ShieldCheck, Trash2, Users, X,
  type LucideIcon,
} from 'lucide-react';
import React from 'react';
import { ApiError, changePassword, createStudent, getAuthSession, listStudents, signIn, signOut, type AuthSession, type AuthUser, type CreatedStudent, type StudentRecord, createCourse, listCourses, type CourseRecord, getCourse, createCourseModule, createCourseLesson, setCourseLessonPublished, setCourseStatus, uploadCourseMaterial, type CourseDetail, type CourseModule, type CourseLesson, listAssignments, createAssignment, type AssignmentRecord, updateStudent, setStudentStatus, resetStudentCredentials, updateCourse, deleteCourse, updateCourseModule, deleteCourseModule, updateCourseLesson, deleteCourseLesson, moveCourseModule, moveCourseLesson, getStudentCourses, setStudentLessonProgress, type StudentLearningCourse, type StudentLearningLesson, listPaymentOrders, getPaymentSummary, createPaymentOrder, getLearningReport, getLearningReportSummary, getAiTutorUsageReport, type AiTutorUsageReport, type LearningReportRow, type LearningReportSummary, type PaymentOrder, listAssessments, createAssessment, addAssessmentQuestion, setAssessmentStatus, listAssessmentResults, type AssessmentResultRecord, type AssessmentRecord, listStudentAssessments, startStudentAssessment, saveStudentAssessmentAnswers, submitStudentAssessment, requestStudentRetake, listRetakeRequests, decideRetakeRequest, type StudentAssessment, type StudentAssessmentAttempt, type AssessmentResult, type RetakeRequestRecord, listCertificates, issueCertificate, revokeCertificate, listStudentCertificates, type CertificateRecord, type StudentCertificate, listNotifications, markNotificationRead, markAllNotificationsRead, type NotificationRecord, getAdminActivity, verifyAdminMfaLogin, getAdminMfaStatus, beginAdminMfaSetup, enableAdminMfa, replaceAdminMfaRecoveryCodes, resetAdminMfaAuthenticator, updateMyStudentProfile, type AdminMfaStatus, askAiTutor, getAiTutorStatus, type AiTutorAnswer, type AiTutorMode } from './api/auth';

type PageId = 'dashboard' | 'students' | 'courses' | 'assignments' | 'payments' | 'assessments' | 'retakes' | 'reports' | 'settings';
type NavItem = { id: PageId; label: string; icon: LucideIcon };

const navItems: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'students', label: 'Students', icon: Users },
  { id: 'courses', label: 'Courses', icon: BookOpen },
  { id: 'assignments', label: 'Access history', icon: GraduationCap },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'assessments', label: 'Assessments', icon: ClipboardCheck },
  { id: 'retakes', label: 'Retake requests', icon: Activity },
  { id: 'reports', label: 'Reports', icon: FileText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const descriptions: Record<PageId, string> = {
  dashboard: 'Your institute at a glance.',
  students: 'Create and manage student accounts.',
  courses: 'Build and organize your course catalog.',
  assignments: 'Review course access activated after payment.',
  payments: 'Create and track Razorpay payment links.',
  assessments: 'Create assessments and review results.',
  retakes: 'Review student requests for another attempt.',
  reports: 'View institute activity and learning progress.',
  settings: 'Manage institute and account preferences.',
};

function parseAdminRoute(hash = window.location.hash): { page: PageId; courseId: string | null } {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const page = navItems.some((item) => item.id === parts[0]) ? parts[0] as PageId : 'dashboard';
  return { page, courseId: page === 'courses' ? parts[1] ?? null : null };
}

function setAdminRoute(page: PageId, courseId?: string | null) {
  const target = `#/${page}${page === 'courses' && courseId ? `/${encodeURIComponent(courseId)}` : ''}`;
  if (window.location.hash !== target) window.location.hash = target;
}

function parseStudentRoute(hash = window.location.hash): { assignmentId: string | null; lessonId: string | null } {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return parts[0] === 'student' && parts[1] === 'course' ? { assignmentId: parts[2] ?? null, lessonId: parts[3] ?? null } : { assignmentId: null, lessonId: null };
}

function setStudentRoute(assignmentId: string, lessonId?: string | null) {
  const target = `#/student/course/${encodeURIComponent(assignmentId)}${lessonId ? `/${encodeURIComponent(lessonId)}` : ''}`;
  if (window.location.hash !== target) window.location.hash = target;
}

function getLastAccessedLesson(course: StudentLearningCourse | undefined): string | null {
  if (!course) return null;
  const publishedLessonIds = new Set(course.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.id)));
  return course.progress.filter((item) => publishedLessonIds.has(item.lessonId)).sort((left, right) => Date.parse(right.lastAccessedAt) - Date.parse(left.lastAccessedAt))[0]?.lessonId ?? null;
}

function todayInInstituteTime() {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata',
  }).format(new Date());
}

export default function App() {
  const [bootState, setBootState] = useState<'checking' | 'ready' | 'offline'>('checking');
  const [session, setSession] = useState<AuthSession | null>(null);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  async function refreshSession() {
    setBootState('checking');
    try {
      setSession(await getAuthSession());
      setBootState('ready');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setSession(null);
        setBootState('ready');
      } else {
        setBootState('offline');
      }
    }
  }

  useEffect(() => { void refreshSession(); }, []);

  async function handleLogin(identifier: string, password: string) {
    const result = await signIn(identifier, password);
    if (result.challengeToken) return result;
    await refreshSession();
    return {};
  }

  async function handleMfaLogin(challengeToken: string, code: string) { await verifyAdminMfaLogin(challengeToken, code); await refreshSession(); }

  async function handlePasswordChange(currentPassword: string, newPassword: string) {
    await changePassword(currentPassword, newPassword);
    await refreshSession();
  }

  async function handleStudentProfileUpdate(fullName: string, phone: string | null) {
    const studentProfile = await updateMyStudentProfile({ fullName, phone });
    setSession((current) => current ? { ...current, user: { ...current.user, studentProfile } } : current);
  }

  async function handleLogout() {
    try { await signOut(); } catch { /* The local view still clears if the session already expired. */ }
    setSession(null);
    setLogoutConfirmOpen(false);
    setBootState('ready');
  }

  const requestLogout = () => setLogoutConfirmOpen(true);
  const withLogoutConfirmation = (content: React.ReactNode) => <>{content}{logoutConfirmOpen && <LogoutConfirmation onCancel={() => setLogoutConfirmOpen(false)} onConfirm={() => void handleLogout()}/>}</>;

  if (bootState === 'checking') return <ServiceMessage title="Checking your sign-in" description="Connecting securely to the institute portal." />;
  if (bootState === 'offline') return <SignInPage onSignIn={handleLogin} onVerifyMfa={handleMfaLogin} serviceUnavailable onRetry={refreshSession} />;
  if (!session) return <SignInPage onSignIn={handleLogin} onVerifyMfa={handleMfaLogin} />;
  if (session.user.status !== 'ACTIVE') return withLogoutConfirmation(<AccountMessage title="Account unavailable" description="This account is disabled. Contact the institute administrator." onLogout={requestLogout} />);
  if (session.accountLocked) return withLogoutConfirmation(<AccountMessage title="Account access is locked" description="A course assignment has expired. Contact the institute administrator to renew access." detail={session.causeAssignmentId ? `Assignment reference: ${session.causeAssignmentId}` : undefined} onLogout={requestLogout} />);
  if (session.user.role === 'STUDENT') return withLogoutConfirmation(<StudentPortalPreview user={session.user} onLogout={requestLogout} onChangePassword={handlePasswordChange} onUpdateProfile={handleStudentProfileUpdate} />);
  return withLogoutConfirmation(<AdminDashboard user={session.user} onLogout={requestLogout} />);
}

function LogoutConfirmation({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onCancel]);
  return <div className="dialog-backdrop logout-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}><section className="student-dialog logout-dialog" role="alertdialog" aria-modal="true" aria-labelledby="logout-title" aria-describedby="logout-description"><div className="logout-dialog-icon"><LogOut size={19}/></div><h2 id="logout-title">Sign out?</h2><p id="logout-description">Are you sure you want to sign out of Vaishnora LMS?</p><div className="dialog-actions"><button className="button-secondary" autoFocus onClick={onCancel}>Stay signed in</button><button className="button-danger" onClick={onConfirm}>Sign out</button></div></section></div>;
}

function NotificationCenter() {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  async function refresh() {
    try { const result = await listNotifications(); setNotifications(result.notifications); setUnreadCount(result.unreadCount); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Notifications could not be loaded.'); }
  }
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    const closeOutside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', closeOutside);
    return () => { window.clearInterval(timer); document.removeEventListener('pointerdown', closeOutside); };
  }, []);
  async function markAll() { setLoading(true); try { await markAllNotificationsRead(); setNotifications((items) => items.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() }))); setUnreadCount(0); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Notifications could not be updated.'); } finally { setLoading(false); } }
  async function openNotification(item: NotificationRecord) {
    if (!item.readAt) { try { await markNotificationRead(item.id); setNotifications((items) => items.map((notification) => notification.id === item.id ? { ...notification, readAt: new Date().toISOString() } : notification)); setUnreadCount((count) => Math.max(0, count - 1)); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Notification could not be marked read.'); return; } }
    setOpen(false);
    if (item.href?.startsWith('#/')) window.location.hash = item.href;
  }
  return <div className="notification-wrap" ref={root}><button className="icon-button notification-button" aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`} aria-expanded={open} onClick={() => { setOpen((value) => !value); if (!open) void refresh(); }}><Bell size={18}/>{unreadCount > 0 && <span className="notification-badge">{unreadCount > 9 ? '9+' : unreadCount}</span>}</button>{open && <div className="popover notification-popover"><div className="notification-heading"><strong>Notifications</strong>{unreadCount > 0 && <button className="button-link" disabled={loading} onClick={() => void markAll()}>Mark all read</button>}</div>{error && <p className="notification-error">{error}</p>}{notifications.length === 0 ? <p className="notification-empty">No notifications yet. Updates will appear here.</p> : <div className="notification-list">{notifications.map((item) => <button type="button" className={`notification-item ${item.readAt ? '' : 'notification-unread'}`} key={item.id} onClick={() => void openNotification(item)}><span className="notification-dot"/><span><strong>{item.title}</strong><small>{item.body}</small><time dateTime={item.createdAt}>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(item.createdAt))}</time></span></button>)}</div>}</div>}</div>;
}

function AdminDashboard({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const [page, setPage] = useState<PageId>(() => parseAdminRoute().page);
  const [studentDialogOpen, setStudentDialogOpen] = useState(false);
  const [studentRefreshKey, setStudentRefreshKey] = useState(0);
  const [createdStudent, setCreatedStudent] = useState<CreatedStudent | null>(null);
  const [courseDialogOpen, setCourseDialogOpen] = useState(false);
  const [courseRefreshKey, setCourseRefreshKey] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileMenuRoot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const syncRoute = () => setPage(parseAdminRoute().page);
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  useEffect(() => {
    function closeFloatingMenus(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      document.querySelectorAll<HTMLDetailsElement>('.course-action-menu[open]').forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
      if (!profileMenuRoot.current?.contains(target)) setProfileOpen(false);
    }
    document.addEventListener('pointerdown', closeFloatingMenus);
    return () => document.removeEventListener('pointerdown', closeFloatingMenus);
  }, []);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setProfileOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, []);

  useEffect(() => {
    if (!studentDialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStudentDialogOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [studentDialogOpen]);

  function navigate(nextPage: PageId, courseId?: string | null) {
    setPage(nextPage);
    setAdminRoute(nextPage, courseId);
    setMobileNavOpen(false);
  }

  const currentPage = navItems.find((item) => item.id === page)!;

  return <div className="app-shell">
    {mobileNavOpen && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
    <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`} aria-label="Main navigation">
      <div className="brand-row">
        <div className="brand-mark" aria-hidden="true">V</div>
        <div className="brand-copy"><span>Vaishnora</span><small>INSTITUTE LMS</small></div>
        <button className="icon-button mobile-close" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}><X size={19}/></button>
      </div>
      <nav className="nav-list">
        {navItems.map(({ id, label, icon: Icon }) => <button
          className={`nav-item ${page === id ? 'nav-item-active' : ''}`}
          key={id}
          type="button"
          aria-current={page === id ? 'page' : undefined}
          onClick={() => navigate(id)}
        ><Icon size={18} strokeWidth={1.8}/><span>{label}</span></button>)}
      </nav>
      <div className="sidebar-footer"><CircleHelp size={17}/><span>Help & support</span></div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={20}/></button>
          <div className="breadcrumbs"><strong>{currentPage.label}</strong></div>
        </div>
        <div className="topbar-actions">
          <NotificationCenter/>
          <div className="topbar-divider" />
          <div className="admin-profile-wrap" ref={profileMenuRoot}>
            <button className="admin-identity" type="button" onClick={() => setProfileOpen((open) => !open)} aria-expanded={profileOpen} aria-haspopup="dialog" aria-label="Open Institute Admin profile" title="Profile">
              <span className="admin-avatar">V</span><span className="admin-profile-email">Institute Admin</span><ChevronDown size={14}/>
            </button>
            {profileOpen && <div className="admin-profile-popover" role="dialog" aria-label="Admin profile">
              <div className="admin-profile-summary"><span className="admin-avatar admin-profile-large-avatar">V</span><div><strong>Institute Admin</strong><small>Vaishnora LMS administrator</small></div></div>
              <div className="admin-profile-email-row"><span>Sign-in email</span><strong>{user.email}</strong></div>
              <div className="admin-profile-status"><span>Account status</span><strong>Active</strong></div>
              <button type="button" className="admin-profile-settings" onClick={() => { setProfileOpen(false); navigate('settings'); }}><ShieldCheck size={15}/>Security & account settings</button>
            </div>}
          </div>
          <button className="icon-button topbar-signout" type="button" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={17}/></button>
        </div>
      </header>

      <div className="page-content">
        {page === 'dashboard' ? <Dashboard onAddStudent={() => setStudentDialogOpen(true)} onNavigate={navigate}/> : page === 'students' ? <StudentsPage key={studentRefreshKey} refreshKey={studentRefreshKey} onAddStudent={() => setStudentDialogOpen(true)}/> : page === 'assignments' ? <AssignmentsPage onGoPayments={() => navigate('payments')}/> : page === 'payments' ? <PaymentsPage onGoCourses={() => navigate('courses')} onGoStudents={() => navigate('students')}/> : page === 'courses' ? <CoursesPage key={courseRefreshKey} refreshKey={courseRefreshKey} onAddCourse={() => setCourseDialogOpen(true)} onNavigateCourse={(courseId) => navigate('courses', courseId)}/> : page === 'reports' ? <ReportsPage/> : page === 'assessments' ? <AssessmentsPage/> : page === 'retakes' ? <RetakeRequestsPage/> : page === 'settings' ? <SettingsPage/> : <SectionPage page={page} onAddStudent={() => setStudentDialogOpen(true)}/>}
      </div>
    </main>

    {studentDialogOpen && <AddStudentDialog onClose={() => setStudentDialogOpen(false)} onCreated={(student) => { setStudentDialogOpen(false); setCreatedStudent(student); setStudentRefreshKey((key) => key + 1); }}/>}
    {createdStudent && <TemporaryStudentPassword student={createdStudent} onClose={() => setCreatedStudent(null)}/>}
    {courseDialogOpen && <AddCourseDialog onClose={() => setCourseDialogOpen(false)} onCreated={() => { setCourseDialogOpen(false); setCourseRefreshKey((key) => key + 1); }}/>}
  </div>;
}


function StudentsPage({ refreshKey, onAddStudent }: { refreshKey: number; onAddStudent: () => void }) {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [pageData, setPageData] = useState<{ students: StudentRecord[]; total: number; nextCursor: string | null }>({ students: [], total: 0, nextCursor: null });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selectedStudent, setSelectedStudent] = useState<StudentRecord | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    listStudents({ q: appliedQuery || undefined }).then((result) => {
      if (active) setPageData(result);
    }).catch((issue) => {
      if (active) setError(issue instanceof Error ? issue.message : 'Student records could not be loaded.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [appliedQuery, refreshKey]);

  async function loadMore() {
    if (!pageData.nextCursor) return;
    setLoadingMore(true);
    setError('');
    try {
      const result = await listStudents({ q: appliedQuery || undefined, cursor: pageData.nextCursor });
      setPageData((current) => ({ ...result, students: [...current.students, ...result.students] }));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'More student records could not be loaded.');
    } finally { setLoadingMore(false); }
  }
  async function changeStatus(student: StudentRecord) {
    const status = student.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      const updated = await setStudentStatus(student.id, status);
      setPageData((current) => ({ ...current, students: current.students.map((row) => row.id === updated.id ? updated : row) }));
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Student status could not be changed.'); }
  }

  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">ADMINISTRATION</p><h1>Students</h1><p className="page-description">Create and manage student accounts.</p></div><button className="button-primary" onClick={onAddStudent}><Plus size={17}/>Add student</button></div>
    <section className="content-section student-directory">
      <div className="student-directory-toolbar"><div className="student-directory-title"><h2>Student directory</h2><span className="student-directory-count">{pageData.total.toLocaleString('en-IN')} {pageData.total === 1 ? 'account' : 'accounts'}</span></div><form className="student-search" onSubmit={(event) => { event.preventDefault(); setAppliedQuery(query.trim()); }}><input aria-label="Search students" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name or email"/><button className="button-secondary" type="submit"><Search size={15}/>Search</button></form></div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {loading ? <div className="directory-message">Loading student accounts…</div> : pageData.students.length === 0 ? <div className="directory-message"><div className="large-empty-icon"><Users size={22}/></div><h2>{appliedQuery ? 'No matching students' : 'No students yet'}</h2><p>{appliedQuery ? 'Try another name or email address.' : 'Add your first student to get the institute directory started.'}</p>{!appliedQuery && <button className="button-primary" onClick={onAddStudent}><Plus size={16}/>Add first student</button>}</div> : <>
        <div className="student-table-wrap student-directory-table-wrap"><table className="student-table student-directory-table"><thead><tr><th>Student</th><th>Email</th><th>Phone</th><th>Status</th><th>Added</th><th>Manage</th></tr></thead><tbody>{pageData.students.map((student) => { const name = student.studentProfile?.fullName ?? 'Student'; return <tr key={student.id}><td><span className="student-row-avatar">{name.slice(0, 1).toUpperCase()}</span><span className="student-row-copy"><strong>{name}</strong><small>Student account</small></span></td><td>{student.email}</td><td>{student.studentProfile?.phone || '—'}</td><td><span className={`student-status ${student.status === 'ACTIVE' ? 'student-status-active' : ''}`}>{student.status === 'ACTIVE' ? 'Active' : 'Suspended'}</span></td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(student.createdAt))}</td><td><details className="course-action-menu student-action-menu"><summary aria-label={`Options for ${name}`} title="Student options"><MoreVertical size={19}/></summary><div className="course-action-panel"><button type="button" onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); setSelectedStudent(student); }}><Pencil size={14}/>Manage student</button><button type="button" onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); void changeStatus(student); }}>{student.status === 'ACTIVE' ? 'Suspend account' : 'Activate account'}</button></div></details></td></tr>; })}</tbody></table></div>
        {pageData.nextCursor && <div className="directory-more"><button className="button-secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more students'}</button></div>}
      </>}
    </section>
    {selectedStudent && <ManageStudentDialog student={selectedStudent} onClose={() => setSelectedStudent(null)} onUpdated={(updated) => { setPageData((current) => ({ ...current, students: current.students.map((row) => row.id === updated.id ? updated : row) })); setSelectedStudent(updated); }} />}
  </>;
}

function ManageStudentDialog({ student, onClose, onUpdated }: { student: StudentRecord; onClose: () => void; onUpdated: (student: StudentRecord) => void }) {
  const [fullName, setFullName] = useState(student.studentProfile?.fullName ?? '');
  const [email, setEmail] = useState(student.email);
  const [phone, setPhone] = useState(student.studentProfile?.phone ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordCopied, setPasswordCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  async function saveDetails(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setSuccess('');
    try { onUpdated(await updateStudent(student.id, { fullName, email, phone: phone.trim() || null })); setSuccess('Student details updated.'); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Student details could not be saved.'); }
    finally { setBusy(false); }
  }
  async function savePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setSuccess('');
    try { await resetStudentCredentials(student.id, password); setPasswordCopied(false); setSuccess('Password reset. Share the new temporary password securely. Student must change it at next sign-in. Existing sessions were signed out.'); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Password could not be reset.'); }
    finally { setBusy(false); }
  }
  return <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="student-dialog manage-student-dialog" role="dialog" aria-modal="true" aria-labelledby="manage-student-title"><div className="dialog-heading"><div><p className="dialog-kicker">STUDENT ACCOUNT</p><h2 id="manage-student-title">Manage student</h2><p>Update profile details or reset sign-in credentials.</p></div><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19}/></button></div>
    <form onSubmit={(event) => void saveDetails(event)}><div className="dialog-fields"><label>Full name<input value={fullName} onChange={(event) => setFullName(event.target.value)} required minLength={2} maxLength={160}/></label><label>Email address<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254}/></label><label>Phone number <span className="optional">Optional</span><input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={32}/></label></div><div className="dialog-actions"><button className="button-primary" disabled={busy} type="submit"><Pencil size={15}/>Save details</button></div></form>
    <form className="credential-reset-form" onSubmit={(event) => void savePassword(event)}><h3><KeyRound size={16}/>Reset password</h3><p>For security, the current password cannot be viewed. Set a new temporary password instead.</p><label>New temporary password<input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={128} required value={password} onChange={(event) => { setPassword(event.target.value); setPasswordCopied(false); }} placeholder="At least 12 characters"/></label><div className="dialog-actions"><button className="button-link" type="button" onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? 'Hide password' : 'Show password'}</button>{success.startsWith('Password reset') && <button className="button-link" type="button" onClick={() => { void navigator.clipboard.writeText(password).then(() => setPasswordCopied(true)).catch(() => setError('Clipboard access is unavailable.')); }}><Copy size={14}/>{passwordCopied ? 'Copied' : 'Copy password'}</button>}<button className="button-secondary" disabled={busy} type="submit">Reset credentials</button></div></form>
    {error && <p className="auth-error" role="alert">{error}</p>}{success && <p className="assignment-success" role="status">{success}</p>}</section></div>;
}



function AssignmentsPage({ onGoPayments }: { onGoPayments: () => void }) {
  const [assignments, setAssignments] = useState<AssignmentRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  async function loadAssignments(cursor?: string) {
    const result = await listAssignments(cursor);
    setAssignments((current) => cursor ? [...current, ...result.assignments] : result.assignments);
    setNextCursor(result.nextCursor);
  }
  useEffect(() => {
    let active = true;
    listAssignments().then((result) => {
      if (!active) return;
      setAssignments(result.assignments);
      setNextCursor(result.nextCursor);
    }).catch((issue) => { if (active) setError(issue instanceof Error ? issue.message : 'Access history could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true); setError('');
    try { await loadAssignments(nextCursor); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'More access history could not be loaded.'); }
    finally { setLoadingMore(false); }
  }

  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">STUDENT ACCESS</p><h1>Access history</h1><p className="page-description">Review course access activated after payment.</p></div></div>
    <section className="content-section payment-access-notice"><div className="payment-access-mark"><ShieldCheck size={20}/></div><div><h2>Course access follows payment</h2><p>Students receive course access automatically after their payment is confirmed. Manual access grants are disabled.</p></div><button className="button-primary" type="button" onClick={onGoPayments}><CreditCard size={16}/>Create payment link</button></section>
    <section className="content-section student-directory assignment-history"><div className="student-directory-toolbar"><div><h2>Access history</h2><p>{assignments.length} shown</p></div></div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {loading ? <div className="directory-message">Loading access history…</div> : assignments.length === 0 ? <div className="directory-message"><div className="large-empty-icon"><GraduationCap size={22}/></div><h2>No access granted yet</h2><p>Course access will appear here after payment confirmation.</p></div> : <><div className="student-table-wrap"><table className="student-table"><thead><tr><th>Student</th><th>Course</th><th>Access period</th><th>Ends</th><th>Status</th></tr></thead><tbody>{assignments.map((assignment) => <tr key={assignment.id}><td><strong>{assignment.student.fullName}</strong><small>{assignment.student.email}</small></td><td>{assignment.course.title}</td><td>{assignment.durationMonths ? `${assignment.durationMonths} ${assignment.durationMonths === 1 ? 'month' : 'months'}` : `${assignment.durationDays} days`}</td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(assignment.expiresAt))}</td><td><span className={`student-status ${assignment.accessStatus === 'ACTIVE' ? 'student-status-active' : ''}`}>{assignment.accessStatus}</span></td></tr>)}</tbody></table></div>{nextCursor && <div className="directory-more"><button className="button-secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more'}</button></div>}</>}
    </section>
  </>;
}

function PaymentsPage({ onGoCourses, onGoStudents }: { onGoCourses: () => void; onGoStudents: () => void }) {
  const [orders, setOrders] = useState<PaymentOrder[]>([]);
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [courseId, setCourseId] = useState('');
  const [durationMonths, setDurationMonths] = useState(1);
  const [amountRupees, setAmountRupees] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [copiedId, setCopiedId] = useState('');

  async function refresh() {
    const result = await listPaymentOrders();
    setOrders(result);
  }
  useEffect(() => {
    let active = true;
    Promise.all([listPaymentOrders(), listCourses({ status: 'PUBLISHED' })]).then(([paymentRows, publishedCourses]) => {
      if (!active) return;
      setOrders(paymentRows); setCourses(publishedCourses.courses);
    }).catch((issue) => { if (active) setError(issue instanceof Error ? issue.message : 'Payment orders could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    const timer = window.setInterval(() => { void listPaymentOrders().then((rows) => { if (active) setOrders(rows); }).catch(() => undefined); }, 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setSuccess('');
    try {
      const order = await createPaymentOrder({ fullName, email, phone: phone || undefined, courseId, durationMonths, amountRupees: Number(amountRupees) });
      setOrders((current) => [order, ...current]); setSuccess('Payment link is ready. Copy it and share it with the customer.');
      setFullName(''); setEmail(''); setPhone(''); setCourseId(''); setAmountRupees('');
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Payment link could not be created.'); }
    finally { setBusy(false); }
  }
  async function copyLink(order: PaymentOrder) {
    if (!order.paymentUrl) return;
    try { await navigator.clipboard.writeText(order.paymentUrl); setCopiedId(order.id); window.setTimeout(() => setCopiedId(''), 1800); }
    catch { setError('Copy was blocked by the browser. Open the payment link and copy it from the address bar.'); }
  }
  const money = (minor: string) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(minor) / 100);
  const date = (value: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(value));

  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">PAYMENTS</p><h1>Payment links</h1><p className="page-description">Choose the course and access period, then share a secure Razorpay link.</p></div></div>
    <section className="content-section assignment-create-card"><div className="section-heading"><div><h2>Create a payment link</h2><p>After successful payment, the student and course access appear automatically. Set the password in Students → Manage.</p></div></div>
      <form className="assignment-grant-form" onSubmit={(event) => void submit(event)}>
        <div className="assignment-form-grid payment-form-grid">
          <label>Student full name<input required minLength={2} maxLength={160} value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Enter full name"/></label>
          <label>Email address<input required type="email" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="student@example.com"/></label>
          <label>Phone number (optional)<input type="tel" maxLength={32} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="10-digit number"/></label>
          <label>Published course<select required value={courseId} onChange={(event) => setCourseId(event.target.value)}><option value="">Select course</option>{courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label>
          <label>Access period<select value={durationMonths} onChange={(event) => setDurationMonths(Number(event.target.value))}><option value={1}>1 month</option><option value={2}>2 months</option><option value={3}>3 months</option><option value={6}>6 months</option><option value={12}>12 months</option><option value={24}>24 months</option><option value={36}>36 months</option></select></label>
          <label>Payment amount (INR)<input required type="number" min="1" max="1000000" step="1" value={amountRupees} onChange={(event) => setAmountRupees(event.target.value)} placeholder="e.g. 5000"/></label>
        </div>
        {courses.length === 0 && <p className="assignment-hint">Publish a course first to make a payment link. <button className="button-link" type="button" onClick={onGoCourses}>Go to courses</button></p>}
        {error && <p className="auth-error" role="alert">{error}</p>}{success && <p className="assignment-success" role="status">{success}</p>}
        <div className="assignment-form-footer"><p><ShieldCheck size={15}/>Link expires in 14 days. Student access starts only after payment confirmation.</p><button className="button-primary" type="submit" disabled={busy || courses.length === 0}>{busy ? 'Creating link…' : 'Create payment link'}</button></div>
      </form>
    </section>
    <section className="content-section student-directory assignment-history"><div className="student-directory-toolbar"><div><h2>Payment requests</h2><p>{orders.length} shown · refreshes automatically</p></div><button className="button-secondary" type="button" onClick={() => void refresh()}>Refresh</button></div>
      {loading ? <div className="directory-message">Loading payment requests…</div> : orders.length === 0 ? <div className="directory-message"><div className="large-empty-icon"><CreditCard size={22}/></div><h2>No payment links yet</h2><p>Create a link above and share it with a customer.</p></div> : <div className="student-table-wrap"><table className="student-table"><thead><tr><th>Student</th><th>Course</th><th>Access</th><th>Amount</th><th>Status</th><th>Next step</th></tr></thead><tbody>{orders.map((order) => <tr key={order.id}><td><strong>{order.fullName}</strong><small>{order.email}</small></td><td>{order.course.title}</td><td>{order.durationMonths} {order.durationMonths === 1 ? 'month' : 'months'}</td><td>{money(order.amountMinor)}</td><td><span className={`student-status ${order.status === 'PAID' || order.status === 'COMPLETED' ? 'student-status-active' : ''}`}>{order.status === 'OPEN' ? 'Awaiting payment' : order.status === 'COMPLETED' ? 'Student ready' : order.status === 'PAID' ? 'Paid · review needed' : order.status}</span>{order.paidAt && <small>{date(order.paidAt)}</small>}</td><td>{order.status === 'OPEN' && order.paymentUrl ? <button className="button-secondary payment-copy-button" type="button" onClick={() => void copyLink(order)}><Copy size={14}/>{copiedId === order.id ? 'Copied' : 'Copy link'}</button> : order.status === 'COMPLETED' ? <button className="button-secondary payment-copy-button" type="button" onClick={onGoStudents}>Manage password</button> : order.status === 'PAID' ? <button className="button-secondary payment-copy-button" type="button" onClick={onGoStudents}>Open Students</button> : '—'}</td></tr>)}</tbody></table></div>}
    </section>
    <p className="payment-next-step"><ShieldCheck size={16}/>When status shows Student ready, open Students → Manage to create their password. The account uses an undisclosed random password until you reset it.</p>
  </>;
}

function CoursesPage({ refreshKey, onAddCourse, onNavigateCourse }: { refreshKey: number; onAddCourse: () => void; onNavigateCourse: (courseId: string | null) => void }) {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [pageData, setPageData] = useState<{ courses: CourseRecord[]; total: number; nextCursor: string | null }>({ courses: [], total: 0, nextCursor: null });
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(() => parseAdminRoute().courseId);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const syncCourseRoute = () => { const route = parseAdminRoute(); if (route.page === 'courses') setSelectedCourseId(route.courseId); };
    window.addEventListener('hashchange', syncCourseRoute);
    return () => window.removeEventListener('hashchange', syncCourseRoute);
  }, []);
  useEffect(() => { onNavigateCourse(selectedCourseId); }, [selectedCourseId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    listCourses({ q: appliedQuery || undefined }).then((result) => { if (active) setPageData(result); })
      .catch((issue) => { if (active) setError(issue instanceof Error ? issue.message : 'Courses could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [appliedQuery, refreshKey]);

  async function loadMore() {
    if (!pageData.nextCursor) return;
    setLoadingMore(true);
    setError('');
    try {
      const result = await listCourses({ q: appliedQuery || undefined, cursor: pageData.nextCursor });
      setPageData((current) => ({ ...result, courses: [...current.courses, ...result.courses] }));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'More courses could not be loaded.');
    } finally { setLoadingMore(false); }
  }

  if (selectedCourseId) return <CourseEditor courseId={selectedCourseId} onBack={() => setSelectedCourseId(null)} onDeleted={() => { setSelectedCourseId(null); setPageData((current) => ({ ...current, courses: current.courses.filter((item) => item.id !== selectedCourseId), total: Math.max(0, current.total - 1) })); }}/>;

  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">ACADEMIC SETUP</p><h1>Courses</h1><p className="page-description">Build and organize your course catalog.</p></div><button className="button-primary" onClick={onAddCourse}><Plus size={17}/>Add course</button></div>
    <section className="content-section student-directory"><div className="student-directory-toolbar"><div><h2>Course catalog</h2><p>{pageData.total} {pageData.total === 1 ? 'course' : 'courses'}</p></div><form className="student-search" onSubmit={(event) => { event.preventDefault(); setAppliedQuery(query.trim()); }}><input aria-label="Search courses" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search course title"/><button className="button-secondary" type="submit">Search</button></form></div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {loading ? <div className="directory-message">Loading courses…</div> : pageData.courses.length === 0 ? <div className="directory-message"><div className="large-empty-icon"><BookOpen size={22}/></div><h2>{appliedQuery ? 'No matching courses' : 'No courses yet'}</h2><p>{appliedQuery ? 'Try another course title.' : 'Add your first course to begin building the institute catalog.'}</p>{!appliedQuery && <button className="button-primary" onClick={onAddCourse}><Plus size={16}/>Add first course</button>}</div> : <>
        <div className="student-table-wrap"><table className="student-table"><thead><tr><th>Course</th><th>Availability</th><th>Modules</th><th>Students</th><th>Status</th><th>Certificate</th><th>Content</th></tr></thead><tbody>{pageData.courses.map((course) => <tr key={course.id}><td><strong>{course.title}</strong><small>{course.description || 'No description added'}</small></td><td>Until archived</td><td>{course._count.modules}</td><td>{course._count.assignments}</td><td><span className={`student-status ${course.status === 'PUBLISHED' ? 'student-status-active' : ''}`}>{course.status === 'DRAFT' ? 'Draft' : course.status === 'PUBLISHED' ? 'Published' : 'Archived'}</span></td><td>{course.certificateEnabled ? 'Enabled' : 'Off'}</td><td><button className="button-link" onClick={() => setSelectedCourseId(course.id)}>Manage content</button></td></tr>)}</tbody></table></div>
        {pageData.nextCursor && <div className="directory-more"><button className="button-secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more courses'}</button></div>}
      </>}
    </section>
  </>;
}


function CourseEditor({ courseId, onBack, onDeleted }: { courseId: string; onBack: () => void; onDeleted: () => void }) {
  const [course, setCourse] = useState<CourseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [moduleDialog, setModuleDialog] = useState(false);
  const [lessonModule, setLessonModule] = useState<CourseModule | null>(null);
  const [editingModule, setEditingModule] = useState<CourseModule | null>(null);
  const [editingLesson, setEditingLesson] = useState<CourseLesson | null>(null);
  const [editingCourse, setEditingCourse] = useState(false);
  const [editCourseTitle, setEditCourseTitle] = useState('');
  const [editCourseDescription, setEditCourseDescription] = useState('');
  const [editCourseCertificateEnabled, setEditCourseCertificateEnabled] = useState(false);
  const [moduleTitle, setModuleTitle] = useState('');
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonContent, setLessonContent] = useState('');
  const [lessonVideo, setLessonVideo] = useState<File | null>(null);
  const [lessonThumbnail, setLessonThumbnail] = useState<File | null>(null);
  const [lessonNotes, setLessonNotes] = useState<File | null>(null);

  async function reload() {
    setError('');
    try { setCourse(await getCourse(courseId)); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Course could not be loaded.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void reload(); }, [courseId]);

  async function addModule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    try { if (editingModule) await updateCourseModule(courseId, editingModule.id, moduleTitle); else await createCourseModule(courseId, moduleTitle); setModuleTitle(''); setEditingModule(null); setModuleDialog(false); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Module could not be saved.'); }
    finally { setBusy(false); }
  }
  async function addLesson(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!lessonModule) return; setBusy(true); setError('');
    try { const lessonId = editingLesson ? editingLesson.id : (await createCourseLesson(courseId, lessonModule.id, { title: lessonTitle, contentText: lessonContent })).id; if (editingLesson) await updateCourseLesson(lessonId, { title: lessonTitle, contentText: lessonContent }); for (const file of [lessonVideo, lessonThumbnail, lessonNotes]) if (file) await uploadCourseMaterial(courseId, lessonModule.id, lessonId, file); setLessonModule(null); setEditingLesson(null); setLessonTitle(''); setLessonContent(''); setLessonVideo(null); setLessonThumbnail(null); setLessonNotes(null); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Lesson could not be saved.'); }
    finally { setBusy(false); }
  }
  async function saveCourse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    try { await updateCourse(courseId, { title: editCourseTitle, description: editCourseDescription.trim() || null, certificateEnabled: editCourseCertificateEnabled }); setEditingCourse(false); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Course details could not be saved.'); }
    finally { setBusy(false); }
  }
  async function removeCourse() {
    if (!window.confirm('Delete this course and its modules, lessons and files? Courses with student access history can only be archived.')) return;
    setBusy(true); setError('');
    try { await deleteCourse(courseId); onDeleted(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Course could not be deleted.'); }
    finally { setBusy(false); }
  }
  async function removeModule(module: CourseModule) {
    if (!window.confirm(`Delete module “${module.title}” and its lessons and files?`)) return;
    setBusy(true); setError('');
    try { await deleteCourseModule(courseId, module.id); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Module could not be deleted.'); }
    finally { setBusy(false); }
  }
  async function removeLesson(lesson: CourseLesson) {
    if (!window.confirm(`Delete lesson “${lesson.title}” and its files?`)) return;
    setBusy(true); setError('');
    try { await deleteCourseLesson(lesson.id); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Lesson could not be deleted.'); }
    finally { setBusy(false); }
  }
  async function uploadLessonFile(moduleId: string, lessonId: string, file: File) {
    setBusy(true); setError('');
    try { await uploadCourseMaterial(courseId, moduleId, lessonId, file); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'File could not be uploaded.'); }
    finally { setBusy(false); }
  }
  async function changeLessonStatus(lessonId: string, published: boolean) {
    setBusy(true); setError('');
    try { await setCourseLessonPublished(lessonId, published); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Lesson status could not be changed.'); }
    finally { setBusy(false); }
  }
  async function changeCourseStatus(status: CourseRecord['status']) {
    setBusy(true); setError('');
    try { await setCourseStatus(courseId, status); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Course status could not be changed.'); }
    finally { setBusy(false); }
  }
  async function moveModule(moduleId: string, direction: 'UP' | 'DOWN') {
    setBusy(true); setError('');
    try { await moveCourseModule(courseId, moduleId, direction); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Module order could not be changed.'); }
    finally { setBusy(false); }
  }
  async function moveLesson(lessonId: string, direction: 'UP' | 'DOWN') {
    setBusy(true); setError('');
    try { await moveCourseLesson(lessonId, direction); await reload(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Lesson order could not be changed.'); }
    finally { setBusy(false); }
  }

  if (loading) return <section className="content-section directory-message">Loading course content…</section>;
  if (!course) return <><div className="page-heading"><div><p className="date-label">COURSE CATALOG</p><h1>Course unavailable</h1></div><button className="button-secondary" onClick={onBack}>Back to courses</button></div>{error && <p className="auth-error" role="alert">{error}</p>}</>;
  return <>
    <div className="page-heading section-page-heading"><div><button className="button-link course-back" onClick={onBack}>← Courses</button><p className="date-label">COURSE CONTENT</p><h1>{course.title}</h1><p className="page-description">{course.description || 'Add modules and lessons to prepare this course.'}</p></div><div className="course-heading-actions"><span className={`student-status ${course.status === 'PUBLISHED' ? 'student-status-active' : ''}`}>{course.status}</span><button className="button-secondary" disabled={busy || course.status === 'ARCHIVED'} onClick={() => { setEditCourseTitle(course.title); setEditCourseDescription(course.description ?? ''); setEditCourseCertificateEnabled(course.certificateEnabled); setEditingCourse(true); }}>Edit course</button>{course.status === 'PUBLISHED' ? <button className="button-secondary" disabled={busy} onClick={() => void changeCourseStatus('DRAFT')}>Move to draft</button> : course.status === 'ARCHIVED' ? <button className="button-secondary" disabled={busy} onClick={() => void changeCourseStatus('DRAFT')}>Restore draft</button> : <button className="button-primary" disabled={busy} onClick={() => void changeCourseStatus('PUBLISHED')}>Publish course</button>}<button className="button-danger" disabled={busy} onClick={() => void removeCourse()}><Trash2 size={15}/>Delete course</button></div></div>
    {error && <p className="auth-error" role="alert">{error}</p>}
    <section className="content-section course-editor-summary"><div><span>Availability</span><strong>No end date</strong></div><div><span>Modules</span><strong>{course.modules.length}</strong></div><button className="button-primary" onClick={() => setModuleDialog(true)} disabled={course.status === 'ARCHIVED'}><Plus size={16}/>Add module</button></section>
    {course.modules.length === 0 ? <section className="content-section directory-message course-empty"><div className="large-empty-icon"><BookOpen size={22}/></div><h2>Build the course outline</h2><p>Add the first module, then place its lessons in order.</p><button className="button-primary" onClick={() => setModuleDialog(true)} disabled={course.status === 'ARCHIVED'}><Plus size={16}/>Add first module</button></section> : <div className="course-module-list">{course.modules.map((module, moduleIndex) => <CourseModuleCard key={module.id} module={module} busy={busy} archived={course.status === 'ARCHIVED'} firstModule={moduleIndex === 0} lastModule={moduleIndex === course.modules.length - 1} onMoveModule={(direction) => void moveModule(module.id, direction)} onMoveLesson={(lessonId, direction) => void moveLesson(lessonId, direction)} onAddLesson={() => { setEditingLesson(null); setLessonTitle(''); setLessonContent(''); setLessonVideo(null); setLessonThumbnail(null); setLessonNotes(null); setLessonModule(module); }} onEditModule={() => { setModuleTitle(module.title); setEditingModule(module); setModuleDialog(true); }} onDeleteModule={() => void removeModule(module)} onEditLesson={(lesson) => { setEditingLesson(lesson); setLessonTitle(lesson.title); setLessonContent(lesson.contentText ?? ''); setLessonVideo(null); setLessonThumbnail(null); setLessonNotes(null); setLessonModule(module); }} onDeleteLesson={(lesson) => void removeLesson(lesson)} onChangeLessonStatus={(lesson) => void changeLessonStatus(lesson.id, !lesson.published)} onUpload={(lessonId, file) => void uploadLessonFile(module.id, lessonId, file)}/>)}</div>}
    {editingCourse && <div className="dialog-backdrop"><section className="student-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-course-title"><div className="dialog-heading"><div><p className="dialog-kicker">COURSE CATALOG</p><h2 id="edit-course-title">Edit course</h2><p>Update the course title and description.</p></div><button className="icon-button" aria-label="Close dialog" onClick={() => setEditingCourse(false)}><X size={19}/></button></div><form onSubmit={(event) => void saveCourse(event)}><div className="dialog-fields"><label>Course title<input value={editCourseTitle} onChange={(event) => setEditCourseTitle(event.target.value)} minLength={3} maxLength={180} required/></label><label>Description<textarea value={editCourseDescription} onChange={(event) => setEditCourseDescription(event.target.value)} maxLength={5000} rows={4}/></label></div><label className="checkbox-field"><input type="checkbox" checked={editCourseCertificateEnabled} onChange={(event) => setEditCourseCertificateEnabled(event.target.checked)}/><span><strong>Offer certificates</strong><small>Eligible students can receive a certificate after course completion.</small></span></label><div className="dialog-actions"><button className="button-secondary" type="button" onClick={() => setEditingCourse(false)}>Cancel</button><button className="button-primary" disabled={busy} type="submit">Save changes</button></div></form></section></div>}
    {moduleDialog && <div className="dialog-backdrop"><section className="student-dialog" role="dialog" aria-modal="true" aria-labelledby="module-dialog-title"><div className="dialog-heading"><div><p className="dialog-kicker">COURSE OUTLINE</p><h2 id="module-dialog-title">{editingModule ? 'Edit module' : 'Add a module'}</h2><p>Modules appear in the order they are added.</p></div><button className="icon-button" aria-label="Close dialog" onClick={() => { setModuleDialog(false); setEditingModule(null); }}><X size={19}/></button></div><form onSubmit={(event) => void addModule(event)}><div className="dialog-fields"><label>Module title<input value={moduleTitle} onChange={(event) => setModuleTitle(event.target.value)} placeholder="e.g. Foundations" minLength={2} maxLength={180} required autoFocus/></label></div><div className="dialog-actions"><button className="button-secondary" type="button" onClick={() => { setModuleDialog(false); setEditingModule(null); }}>Cancel</button><button className="button-primary" disabled={busy} type="submit">{busy ? 'Saving…' : editingModule ? 'Save changes' : 'Add module'}</button></div></form></section></div>}
    {lessonModule && <div className="dialog-backdrop"><section className="student-dialog lesson-dialog" role="dialog" aria-modal="true" aria-labelledby="lesson-dialog-title"><div className="dialog-heading"><div><p className="dialog-kicker">{lessonModule.title}</p><h2 id="lesson-dialog-title">{editingLesson ? 'Edit lesson' : 'Add a lesson'}</h2><p>Add written notes here, and attach video, thumbnail or PDF materials.</p></div><button className="icon-button" aria-label="Close dialog" onClick={() => { setLessonModule(null); setEditingLesson(null); }}><X size={19}/></button></div><form onSubmit={(event) => void addLesson(event)}><div className="dialog-fields"><label>Lesson title<input value={lessonTitle} onChange={(event) => setLessonTitle(event.target.value)} placeholder="Enter lesson title" minLength={2} maxLength={180} required autoFocus/></label><label>Lesson notes<textarea value={lessonContent} onChange={(event) => setLessonContent(event.target.value)} placeholder="Write the lesson notes" minLength={1} maxLength={50000} rows={6} required/></label><div className="lesson-file-fields"><label className="button-secondary">{lessonVideo ? `Video: ${lessonVideo.name}` : 'Add / replace video'}<input type="file" accept=".mp4,.webm,.mov" onChange={(event) => setLessonVideo(event.target.files?.[0] ?? null)}/></label><label className="button-secondary">{lessonThumbnail ? `Thumbnail: ${lessonThumbnail.name}` : 'Add / replace thumbnail'}<input type="file" accept=".png,.jpg,.jpeg" onChange={(event) => setLessonThumbnail(event.target.files?.[0] ?? null)}/></label><label className="button-secondary">{lessonNotes ? `PDF / notes: ${lessonNotes.name}` : 'Attach PDF / notes'}<input type="file" accept=".pdf,.docx,.pptx" onChange={(event) => setLessonNotes(event.target.files?.[0] ?? null)}/></label></div><p className="lesson-file-hint">Text-based PDFs are indexed for AI Tutor (max 30 MB, 150 pages). Scanned PDFs are not OCR processed.</p></div><div className="dialog-actions"><button className="button-secondary" type="button" onClick={() => { setLessonModule(null); setEditingLesson(null); }}>Cancel</button><button className="button-primary" disabled={busy} type="submit">{busy ? 'Saving…' : editingLesson ? 'Save changes' : 'Save lesson draft'}</button></div></form></section></div>}
  </>;
}

function CourseModuleCard({ module, busy, archived, firstModule, lastModule, onMoveModule, onMoveLesson, onAddLesson, onEditModule, onDeleteModule, onEditLesson, onDeleteLesson, onChangeLessonStatus, onUpload }: { module: CourseModule; busy: boolean; archived: boolean; firstModule: boolean; lastModule: boolean; onMoveModule: (direction: 'UP' | 'DOWN') => void; onMoveLesson: (lessonId: string, direction: 'UP' | 'DOWN') => void; onAddLesson: () => void; onEditModule: () => void; onDeleteModule: () => void; onEditLesson: (lesson: CourseLesson) => void; onDeleteLesson: (lesson: CourseLesson) => void; onChangeLessonStatus: (lesson: CourseLesson) => void; onUpload: (lessonId: string, file: File) => void }) {
  function upload(lessonId: string, event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) onUpload(lessonId, file);
    event.currentTarget.closest('details')?.removeAttribute('open');
    event.target.value = '';
  }
  function closeMenu(event: React.MouseEvent<HTMLButtonElement>) {
    event.currentTarget.closest('details')?.removeAttribute('open');
  }
  return <section className="content-section course-module-card"><div className="course-module-heading"><div><p className="dialog-kicker">MODULE {String(module.position).padStart(2, '0')}</p><h2>{module.title}</h2><p>{module.lessons.length} {module.lessons.length === 1 ? 'lesson' : 'lessons'}</p></div><div className="module-row-actions"><button className="button-secondary" disabled={busy || archived} onClick={onAddLesson}><Plus size={15}/>Add lesson</button><details className="course-action-menu"><summary aria-label={`Options for module ${module.title}`} title="Module options"><MoreVertical size={19}/></summary><div className="course-action-panel"><button type="button" disabled={busy || archived || firstModule} onClick={(event) => { closeMenu(event); onMoveModule('UP'); }}><ArrowUp size={14}/>Move up</button><button type="button" disabled={busy || archived || lastModule} onClick={(event) => { closeMenu(event); onMoveModule('DOWN'); }}><ArrowDown size={14}/>Move down</button><div className="course-menu-divider"/><button type="button" aria-label="Edit module" disabled={busy || archived} onClick={(event) => { closeMenu(event); onEditModule(); }}><Pencil size={14}/>Edit module</button><button type="button" aria-label="Delete module" disabled={busy} onClick={(event) => { closeMenu(event); onDeleteModule(); }}><Trash2 size={14}/>Delete module</button></div></details></div></div>
    {module.lessons.length > 0 && <div className="course-lesson-list">{module.lessons.map((lesson, lessonIndex) => <article className="course-lesson-row" key={lesson.id}><span className="lesson-position">{String(lesson.position).padStart(2, '0')}</span><div className="course-lesson-copy"><strong>{lesson.title}</strong><small>{lesson.contentText?.slice(0, 110) || 'No lesson content'}</small>{lesson.materials.length > 0 && <div className="lesson-material-list">{lesson.materials.map((material) => <a key={material.id} href={`/api/v1/materials/${encodeURIComponent(material.id)}/download`}>{material.originalName}</a>)}</div>}</div><span className={`student-status ${lesson.published ? 'student-status-active' : ''}`}>{lesson.published ? 'Published' : 'Draft'}</span><details className="course-action-menu lesson-action-menu"><summary aria-label={`Options for lesson ${lesson.title}`} title="Lesson options"><MoreVertical size={19}/></summary><div className="course-action-panel"><label><span>{lesson.materials.some((item) => item.mimeType.startsWith('video/')) ? 'Replace video' : 'Add video'}</span><input type="file" accept=".mp4,.webm,.mov" disabled={busy || archived} onChange={(event) => upload(lesson.id, event)}/></label><label><span>{lesson.materials.some((item) => item.mimeType.startsWith('image/')) ? 'Replace thumbnail' : 'Add thumbnail'}</span><input type="file" accept=".png,.jpg,.jpeg" disabled={busy || archived} onChange={(event) => upload(lesson.id, event)}/></label><label><span>PDF / notes</span><input type="file" accept=".pdf,.docx,.pptx" disabled={busy || archived} onChange={(event) => upload(lesson.id, event)}/></label><div className="course-menu-divider"/><button type="button" disabled={busy || archived || lessonIndex === 0} onClick={(event) => { closeMenu(event); onMoveLesson(lesson.id, 'UP'); }}><ArrowUp size={14}/>Move up</button><button type="button" disabled={busy || archived || lessonIndex === module.lessons.length - 1} onClick={(event) => { closeMenu(event); onMoveLesson(lesson.id, 'DOWN'); }}><ArrowDown size={14}/>Move down</button><div className="course-menu-divider"/><button type="button" aria-label="Edit lesson" disabled={busy || archived} onClick={(event) => { closeMenu(event); onEditLesson(lesson); }}><Pencil size={14}/>Edit lesson</button><button type="button" aria-label="Delete lesson" disabled={busy} onClick={(event) => { closeMenu(event); onDeleteLesson(lesson); }}><Trash2 size={14}/>Delete lesson</button><button type="button" aria-label={lesson.published ? 'Unpublish lesson' : 'Publish lesson'} disabled={busy || archived} onClick={(event) => { closeMenu(event); onChangeLessonStatus(lesson); }}>{lesson.published ? 'Unpublish lesson' : 'Publish lesson'}</button></div></details></article>)}</div>}
  </section>;
}

function AddCourseDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [certificateEnabled, setCertificateEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await createCourse({ title, description: description.trim() || undefined, certificateEnabled });
      onCreated();
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Course could not be created.'); }
    finally { setBusy(false); }
  }
  return <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="student-dialog" role="dialog" aria-modal="true" aria-labelledby="course-dialog-title"><div className="dialog-heading"><div><p className="dialog-kicker">COURSE CATALOG</p><h2 id="course-dialog-title">Add a course</h2><p>Courses stay available until you archive them.</p></div><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19}/></button></div>
    <form onSubmit={(event) => void submit(event)}><div className="dialog-fields"><label>Course title<input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Spoken English – Level 1" required minLength={3} maxLength={180} autoFocus/></label><label>Description <span className="optional">Optional</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What will students learn?" maxLength={5000} rows={3}/></label></div><label className="checkbox-field"><input type="checkbox" checked={certificateEnabled} onChange={(event) => setCertificateEnabled(event.target.checked)}/><span><strong>Offer certificates</strong><small>Eligible students can receive a certificate after course completion.</small></span></label>
    {error && <p className="auth-error" role="alert">{error}</p>}<div className="preview-message"><ShieldCheck size={17}/><p>Course has no end date. Each student’s access period is set separately.</p></div><div className="dialog-actions"><button className="button-secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="button-primary" type="submit" disabled={busy}><Plus size={16}/>{busy ? 'Saving…' : 'Save draft'}</button></div></form></section></div>;
}

function AddStudentDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (student: CreatedStudent) => void }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { onCreated(await createStudent({ fullName, email, phone: phone.trim() || undefined, temporaryPassword })); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Student account could not be created.'); }
    finally { setBusy(false); }
  }
  return <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="student-dialog" role="dialog" aria-modal="true" aria-labelledby="student-dialog-title"><div className="dialog-heading"><div><p className="dialog-kicker">STUDENT ACCOUNTS</p><h2 id="student-dialog-title">Add a student</h2><p>Set the sign-in details to share with the student.</p></div><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19}/></button></div>
      <form onSubmit={(event) => void submit(event)}><div className="dialog-fields"><label>Full name<input type="text" placeholder="Enter student name" value={fullName} onChange={(event) => setFullName(event.target.value)} required minLength={2} maxLength={160} autoFocus/></label><label>Email address<input type="email" placeholder="name@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254}/></label><label>Phone number <span className="optional">Optional</span><input type="tel" placeholder="Enter phone number" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={32}/></label><label>Sign-in password<input type="password" placeholder="At least 12 characters" value={temporaryPassword} onChange={(event) => setTemporaryPassword(event.target.value)} required minLength={12} maxLength={128} autoComplete="new-password"/></label></div>
        <div className="preview-message"><ShieldCheck size={17}/><p>This is the student's sign-in password. Share it securely.</p></div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button-secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="button-primary" type="submit" disabled={busy}><Plus size={16}/>{busy ? 'Creating…' : 'Create student'}</button></div>
      </form>
    </section>
  </div>;
}

function TemporaryStudentPassword({ student, onClose }: { student: CreatedStudent; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copyPassword() {
    try { await navigator.clipboard.writeText(student.temporaryPassword); setCopied(true); }
    catch { setCopied(false); }
  }
  return <div className="dialog-backdrop"><section className="student-dialog" role="dialog" aria-modal="true" aria-labelledby="temporary-password-title"><div className="dialog-heading"><div><p className="dialog-kicker">ACCOUNT CREATED</p><h2 id="temporary-password-title">Share sign-in details</h2><p>Share these details with the student securely.</p></div></div><div className="credential-summary"><span>Student</span><strong>{student.student.studentProfile?.fullName}</strong><span>Email</span><strong>{student.student.email}</strong><span>Sign-in password</span><code>{student.temporaryPassword}</code></div><div className="preview-message"><ShieldCheck size={17}/><p>This password stays as the student's sign-in credential.</p></div><div className="dialog-actions"><button className="button-secondary" onClick={() => void copyPassword()}>{copied ? 'Copied' : 'Copy password'}</button><button className="button-primary" onClick={onClose}>Done</button></div></section></div>;
}

function ServiceMessage({ title, description, onRetry }: { title: string; description: string; onRetry?: () => void }) {
  return <div className="auth-shell"><section className="auth-card service-card"><div className="brand-mark auth-mark">V</div><p className="auth-eyebrow">VAISHNORA · INSTITUTE LMS</p><h1>{title}</h1><p className="auth-description">{description}</p>{onRetry && <button className="button-primary auth-submit" onClick={() => void onRetry()}>Retry connection</button>}</section></div>;
}

function SignInPage({ onSignIn, onVerifyMfa, serviceUnavailable = false, onRetry }: { onSignIn: (identifier: string, password: string) => Promise<{ challengeToken?: string }>; onVerifyMfa: (challengeToken: string, code: string) => Promise<void>; serviceUnavailable?: boolean; onRetry?: () => void }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (challengeToken) { await onVerifyMfa(challengeToken, mfaCode.trim()); }
      else { const result = await onSignIn(identifier.trim(), password); if (result.challengeToken) { setChallengeToken(result.challengeToken); setPassword(''); setError(''); } }
    }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Sign-in could not be completed.'); }
    finally { setBusy(false); }
  }
  return <div className="auth-shell"><section className="auth-card">
    <div className="auth-brand"><div className="brand-mark auth-mark">V</div><div><strong>Vaishnora</strong><small>INSTITUTE LMS</small></div></div>
    <p className="auth-eyebrow">WELCOME BACK</p><h1>{challengeToken ? 'Verify it’s you' : 'Sign in to continue'}</h1><p className="auth-description">{challengeToken ? 'Enter your authenticator code or a recovery code.' : 'Use the login details provided by your institute administrator. Your account opens the correct Admin or Student portal automatically.'}</p>
    {serviceUnavailable && <div className="auth-offline" role="status"><span>Sign-in service is not connected yet.</span><button type="button" onClick={() => onRetry?.()}>Retry</button></div>}
    <form className="auth-form" onSubmit={submit}>
      {challengeToken ? <label>Authenticator or recovery code<input autoComplete="one-time-code" name="mfa-code" value={mfaCode} onChange={(event) => setMfaCode(event.target.value)} required maxLength={32} autoFocus disabled={serviceUnavailable}/></label> : <><label>Username or email<input autoComplete="username" name="username" value={identifier} onChange={(event) => setIdentifier(event.target.value)} required maxLength={254} autoFocus disabled={serviceUnavailable}/></label>
      <label>Password<input autoComplete="current-password" name="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128} disabled={serviceUnavailable}/></label></>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="button-primary auth-submit" disabled={busy || serviceUnavailable}>{busy ? 'Verifying…' : challengeToken ? 'Verify and sign in' : 'Sign in securely'}</button>
      {challengeToken && <button className="button-link auth-logout" type="button" onClick={() => { setChallengeToken(null); setMfaCode(''); setError(''); }}>Back to password</button>}
    </form>
    <p className="auth-footnote"><ShieldCheck size={15}/> Accounts are created by your institute administrator.</p>
  </section></div>;
}

function PasswordChangePage({ user, onChangePassword, onLogout }: { user: AuthUser; onChangePassword: (current: string, next: string) => Promise<void>; onLogout: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (next.length < 12) { setError('Use at least 12 characters for your new password.'); return; }
    if (next !== confirm) { setError('The new passwords do not match.'); return; }
    setBusy(true);
    try { await onChangePassword(current, next); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Password could not be changed.'); }
    finally { setBusy(false); }
  }
  return <div className="auth-shell"><section className="auth-card">
    <p className="auth-eyebrow">FIRST SIGN-IN · {user.email}</p><h1>Choose a new password</h1><p className="auth-description">Set a private password before opening your account.</p>
    <form className="auth-form" onSubmit={submit}>
      <label>Temporary password<input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required maxLength={128}/></label>
      <label>New password<input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} required minLength={12} maxLength={128}/></label>
      <label>Confirm new password<input type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={12} maxLength={128}/></label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="button-primary auth-submit" disabled={busy}>{busy ? 'Updating password…' : 'Change password'}</button>
      <button className="button-link auth-logout" type="button" onClick={onLogout}>Sign out</button>
    </form>
  </section></div>;
}

function AccountMessage({ title, description, detail, onLogout }: { title: string; description: string; detail?: string; onLogout: () => void }) {
  return <div className="auth-shell"><section className="auth-card service-card"><div className="large-empty-icon"><ShieldCheck size={23}/></div><p className="auth-eyebrow">ACCOUNT ACCESS</p><h1>{title}</h1><p className="auth-description">{description}</p>{detail && <p className="account-detail">{detail}</p>}<button className="button-secondary auth-submit" onClick={onLogout}>Sign out</button></section></div>;
}

function StudentPortalPreview({ user, onLogout, onChangePassword, onUpdateProfile }: { user: AuthUser; onLogout: () => void; onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>; onUpdateProfile: (fullName: string, phone: string | null) => Promise<void> }) {
  const [courses, setCourses] = useState<StudentLearningCourse[]>([]);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(null);
  const [lessonSearch, setLessonSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingProgress, setSavingProgress] = useState(false);
  const [error, setError] = useState('');
  const [accountOpen, setAccountOpen] = useState(false);
  const [studentNavOpen, setStudentNavOpen] = useState(false);
  const [studentSection, setStudentSection] = useState<'courses' | 'assessments' | 'reports' | 'certificates'>('courses');
  const lastVisitedLesson = useRef('');

  useEffect(() => {
    let active = true;
    getStudentCourses().then((result) => { if (active) { setCourses(result); const route = parseStudentRoute(); const selectedCourse = result.find((item) => item.assignmentId === route.assignmentId) ?? result[0]; setSelectedAssignmentId(selectedCourse?.assignmentId ?? null); setSelectedLessonId(route.lessonId ?? getLastAccessedLesson(selectedCourse)); } })
      .catch((issue) => { if (active) setError(issue instanceof Error ? issue.message : 'Your courses could not be loaded.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const syncStudentRoute = () => { const route = parseStudentRoute(); const course = courses.find((item) => item.assignmentId === route.assignmentId); if (course) { setSelectedAssignmentId(course.assignmentId); setSelectedLessonId(route.lessonId ?? getLastAccessedLesson(course)); } };
    window.addEventListener('hashchange', syncStudentRoute);
    return () => window.removeEventListener('hashchange', syncStudentRoute);
  }, [courses]);

  const selected = courses.find((item) => item.assignmentId === selectedAssignmentId) ?? null;
  const allLessons = selected?.course.modules.flatMap((module) => module.lessons.map((lesson) => ({ ...lesson, moduleTitle: module.title }))) ?? [];
  const currentLesson = allLessons.find((lesson) => lesson.id === selectedLessonId) ?? allLessons[0] ?? null;
  const currentLessonIndex = currentLesson ? allLessons.findIndex((lesson) => lesson.id === currentLesson.id) : -1;
  const visibleModules = selected?.course.modules.map((module) => ({ ...module, lessons: module.lessons.filter((lesson) => `${module.title} ${lesson.title}`.toLocaleLowerCase().includes(lessonSearch.trim().toLocaleLowerCase())) })).filter((module) => module.lessons.length > 0) ?? [];
  const completedIds = new Set(selected?.progress.filter((item) => item.completedAt).map((item) => item.lessonId) ?? []);
  const completionPercent = allLessons.length ? Math.round((completedIds.size / allLessons.length) * 100) : 0;
  const daysUntilExpiry = selected ? Math.ceil((new Date(selected.expiresAt).getTime() - Date.now()) / 86_400_000) : null;

  useEffect(() => {
    if (selected && !selected.course.modules.some((module) => module.lessons.some((lesson) => lesson.id === selectedLessonId))) setSelectedLessonId(selected.course.modules[0]?.lessons[0]?.id ?? null);
  }, [selectedAssignmentId, courses]);

  useEffect(() => {
    if (!selected || !currentLesson) return;
    const key = `${selected.assignmentId}:${currentLesson.id}`;
    if (lastVisitedLesson.current === key) return;
    lastVisitedLesson.current = key;
    void setStudentLessonProgress(selected.assignmentId, currentLesson.id, completedIds.has(currentLesson.id)).then((progress) => {
      setCourses((current) => current.map((item) => item.assignmentId === selected.assignmentId ? { ...item, progress: [...item.progress.filter((entry) => entry.lessonId !== currentLesson.id), progress] } : item));
    }).catch((issue) => setError(issue instanceof Error ? issue.message : 'Lesson activity could not be saved.'));
  }, [selected?.assignmentId, currentLesson?.id]);

  async function toggleLessonCompletion() {
    if (!selected || !currentLesson) return;
    setSavingProgress(true); setError('');
    const completed = !completedIds.has(currentLesson.id);
    try {
      const progress = await setStudentLessonProgress(selected.assignmentId, currentLesson.id, completed);
      setCourses((current) => current.map((item) => item.assignmentId === selected.assignmentId ? { ...item, progress: [...item.progress.filter((entry) => entry.lessonId !== currentLesson.id), progress] } : item));
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Lesson progress could not be saved.'); }
    finally { setSavingProgress(false); }
  }

  function moveLesson(offset: number) {
    const nextLesson = allLessons[currentLessonIndex + offset];
    if (!selected || !nextLesson) return;
    setSelectedLessonId(nextLesson.id);
    setStudentRoute(selected.assignmentId, nextLesson.id);
  }

  return <div className="student-preview">{studentNavOpen && <button className="student-nav-backdrop" aria-label="Close navigation" onClick={() => setStudentNavOpen(false)}/>}<header className="student-preview-bar"><button className="icon-button student-nav-toggle" aria-label="Open navigation" onClick={() => setStudentNavOpen(true)}><Menu size={19}/></button><div className="auth-brand"><div className="brand-mark">V</div><div><strong>Vaishnora</strong><small>STUDENT PORTAL</small></div></div><NotificationCenter/><div className="topbar-divider student-topbar-divider"/><button className="student-profile-trigger" type="button" onClick={() => setAccountOpen(true)} aria-label="Open your profile" title="Profile"><span className="admin-avatar">{(user.studentProfile?.fullName || 'S').slice(0, 1).toUpperCase()}</span><span className="student-profile-name">{user.studentProfile?.fullName || 'My profile'}</span><ChevronDown size={14}/></button><button className="icon-button topbar-signout" type="button" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={17}/></button></header><div className="student-portal-shell"><aside className={`student-main-sidebar ${studentNavOpen ? 'student-main-sidebar-open' : ''}`} aria-label="Student navigation"><div className="student-nav-brand"><span className="brand-mark">V</span><strong>Vaishnora</strong><button className="icon-button student-nav-close" aria-label="Close navigation" onClick={() => setStudentNavOpen(false)}><X size={18}/></button></div><button className={studentSection === 'courses' ? 'active' : ''} onClick={() => { setStudentSection('courses'); setStudentNavOpen(false); }}><BookOpen size={17}/>My courses</button><button className={studentSection === 'assessments' ? 'active' : ''} onClick={() => { setStudentSection('assessments'); setStudentNavOpen(false); }}><ClipboardCheck size={17}/>Assessments</button><button className={studentSection === 'reports' ? 'active' : ''} onClick={() => { setStudentSection('reports'); setStudentNavOpen(false); }}><Activity size={17}/>Progress reports</button><button className={studentSection === 'certificates' ? 'active' : ''} onClick={() => { setStudentSection('certificates'); setStudentNavOpen(false); }}><Award size={17}/>Certificates</button></aside><main className="student-portal-main"><section className="student-welcome"><p className="auth-eyebrow">YOUR LEARNING SPACE</p><h1>{studentSection === 'courses' ? 'My courses' : studentSection === 'assessments' ? 'Assessments' : studentSection === 'reports' ? 'Progress reports' : 'My certificates'}</h1><p>{studentSection === 'courses' ? 'Pick up where you left off and keep your progress moving.' : studentSection === 'assessments' ? 'Review and complete assessments for your courses.' : studentSection === 'reports' ? 'See your learning progress across assigned courses.' : 'View certificates issued for completed courses.'}</p></section>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {selected && daysUntilExpiry !== null && daysUntilExpiry <= 7 && daysUntilExpiry >= 0 && <div className="student-access-reminder" role="status"><ShieldCheck size={17}/><span><strong>Course access ends {daysUntilExpiry === 0 ? 'today' : `in ${daysUntilExpiry} ${daysUntilExpiry === 1 ? 'day' : 'days'}`}.</strong> Contact your institute administrator to renew access and avoid an account lock.</span></div>}
    {studentSection === 'courses' && (loading ? <section className="content-section student-empty"><p>Loading your courses…</p></section> : courses.length === 0 ? <section className="content-section student-empty"><div className="large-empty-icon"><BookOpen size={23}/></div><h2>No course access yet</h2><p>Your institute administrator will assign courses to your account.</p></section> : <div className="student-learning-layout"><aside className="content-section student-course-sidebar"><div className="student-sidebar-heading"><h2>My courses</h2><span>{courses.length}</span></div>{courses.map((item) => {
      const count = item.course.modules.reduce((sum, module) => sum + module.lessons.length, 0);
      const done = item.progress.filter((progress) => progress.completedAt).length;
      const percent = count ? Math.round(done / count * 100) : 0;
      const lastLesson = getLastAccessedLesson(item);
      const date = (value: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(value));
      const accessPeriod = item.durationMonths ? `${item.durationMonths} ${item.durationMonths === 1 ? 'month' : 'months'} access` : `${item.durationDays} days access`;
      return <button key={item.assignmentId} className={`student-course-card ${selectedAssignmentId === item.assignmentId ? 'student-course-card-active' : ''}`} onClick={() => { setSelectedAssignmentId(item.assignmentId); setSelectedLessonId(lastLesson); setStudentRoute(item.assignmentId, lastLesson); }}><strong>{item.course.title}</strong><span>{count} {count === 1 ? 'lesson' : 'lessons'} · {percent}% complete</span><small>{accessPeriod} · {date(item.startDate)} – {date(item.expiresAt)}</small></button>;
    })}</aside>
    {selected && <section className="student-learning-main"><header className="student-course-header"><div><p className="auth-eyebrow">COURSE</p><h2>{selected.course.title}</h2><p>{selected.course.description || 'Work through the lessons at your own pace.'}</p></div><div className="student-progress-summary"><strong>{completionPercent}%</strong><span>{completedIds.size} of {allLessons.length} lessons</span><div className="student-progress-track"><span style={{ width: `${completionPercent}%` }}/></div><small>Access until {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(selected.expiresAt))}</small></div></header>
      {allLessons.length === 0 ? <section className="content-section student-empty"><h2>Lessons are being prepared</h2><p>Your administrator will publish the course lessons here.</p></section> : <div className="student-lesson-layout"><nav className="content-section student-lesson-nav" aria-label="Course lessons"><h3>Course lessons</h3><label className="student-lesson-search"><Search size={14}/><input type="search" value={lessonSearch} onChange={(event) => setLessonSearch(event.target.value)} placeholder="Find a lesson" aria-label="Find a lesson"/></label>{visibleModules.length === 0 ? <p className="student-lesson-no-results">No lessons match your search.</p> : visibleModules.map((module) => <details key={module.id} open={Boolean(lessonSearch) || module.position === 1}><summary>{module.title}</summary>{module.lessons.map((lesson) => <button key={lesson.id} className={`student-lesson-nav-item ${currentLesson.id === lesson.id ? 'student-lesson-nav-active' : ''}`} onClick={() => { setSelectedLessonId(lesson.id); setStudentRoute(selected.assignmentId, lesson.id); }}><span>{completedIds.has(lesson.id) ? <Check size={14}/> : <span className="student-lesson-dot"/>}</span><span>{lesson.title}</span></button>)}</details>)}</nav>
      <article className="content-section student-lesson-view"><div className="student-lesson-title"><div><p className="auth-eyebrow">{currentLesson.moduleTitle}</p><h3>{currentLesson.title}</h3></div><span>{completedIds.has(currentLesson.id) ? 'Completed' : 'In progress'}</span></div>
        {(() => { const video = currentLesson.materials.find((material) => material.mimeType.startsWith('video/')); const thumbnail = currentLesson.materials.find((material) => material.mimeType.startsWith('image/')); return video ? <video className="student-video-player" controls playsInline preload="metadata" poster={thumbnail ? `/api/v1/materials/${encodeURIComponent(thumbnail.id)}/download` : undefined} src={`/api/v1/materials/${encodeURIComponent(video.id)}/download`}/> : thumbnail ? <img className="student-lesson-thumbnail" src={`/api/v1/materials/${encodeURIComponent(thumbnail.id)}/download`} alt={`${currentLesson.title} thumbnail`}/> : <div className="student-lesson-placeholder"><BookOpen size={26}/><span>Lesson materials</span></div>; })()}
        {currentLesson.contentText && <section className="student-lesson-notes"><h4>Lesson notes</h4><p>{currentLesson.contentText}</p></section>}
        {currentLesson.materials.filter((material) => !material.mimeType.startsWith('video/') && !material.mimeType.startsWith('image/')).length > 0 && <section className="student-material-links"><h4>Files and notes</h4>{currentLesson.materials.filter((material) => !material.mimeType.startsWith('video/') && !material.mimeType.startsWith('image/')).map((material) => <a key={material.id} href={`/api/v1/materials/${encodeURIComponent(material.id)}/download`} target="_blank" rel="noreferrer"><FileText size={16}/><span>{material.originalName}</span><ArrowRight size={14}/></a>)}</section>}
        <div className="student-lesson-footer"><span>Course access ends {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(selected.expiresAt))}</span><div className="student-lesson-controls"><button className="button-secondary" disabled={currentLessonIndex <= 0} onClick={() => moveLesson(-1)}>Previous</button><button className={completedIds.has(currentLesson.id) ? 'button-secondary' : 'button-primary'} disabled={savingProgress} onClick={() => void toggleLessonCompletion()}>{completedIds.has(currentLesson.id) ? <><Check size={15}/>Completed · undo</> : <><Check size={15}/>{savingProgress ? 'Saving…' : 'Mark complete'}</>}</button><button className="button-secondary" disabled={currentLessonIndex >= allLessons.length - 1} onClick={() => moveLesson(1)}>Next lesson</button></div></div>
      </article></div>}
      {studentSection === 'courses' && <StudentAiTutor assignmentId={selected.assignmentId} lessonId={currentLesson?.id} onOpenSource={(lessonId) => { setSelectedLessonId(lessonId); setStudentRoute(selected.assignmentId, lessonId); }} />}
    </section>}</div>)}
    {studentSection === 'assessments' && (courses.length ? courses.map((course) => <section className="student-section-panel" key={course.assignmentId}><h2>{course.course.title}</h2><StudentAssessmentList assignmentId={course.assignmentId}/></section>) : <section className="content-section student-empty"><h2>No course access yet</h2></section>)}
    {studentSection === 'reports' && <section className="student-report-grid">{courses.map((course) => { const lessonCount = course.course.modules.reduce((sum, module) => sum + module.lessons.length, 0); const completed = course.progress.filter((item) => item.completedAt).length; const percent = lessonCount ? Math.round(completed / lessonCount * 100) : 0; return <article className="content-section student-report-card" key={course.assignmentId}><p>{course.course.title}</p><strong>{percent}%</strong><span>{completed} of {lessonCount} lessons complete</span><div className="student-progress-track"><span style={{ width: `${percent}%` }}/></div></article>; })}</section>}
    {studentSection === 'certificates' && <StudentCertificateList/>}
  </main></div>{accountOpen && <StudentAccountDialog user={user} onClose={() => setAccountOpen(false)} onUpdateProfile={onUpdateProfile}/>}</div>;
}

function StudentAccountDialog({ user, onClose, onUpdateProfile }: { user: AuthUser; onClose: () => void; onUpdateProfile: (fullName: string, phone: string | null) => Promise<void> }) {
  const [fullName, setFullName] = useState(user.studentProfile?.fullName ?? '');
  const [phone, setPhone] = useState(user.studentProfile?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function saveProfile(event: React.FormEvent) {
    event.preventDefault(); setError(''); setNotice('');
    if (fullName.trim().length < 2) { setError('Enter your full name.'); return; }
    setBusy(true);
    try { await onUpdateProfile(fullName.trim(), phone.trim() || null); setNotice('Your profile was updated.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Profile could not be updated.'); }
    finally { setBusy(false); }
  }
  return <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}><section className="student-dialog student-account-dialog" role="dialog" aria-modal="true" aria-labelledby="student-account-title"><div className="dialog-heading"><div><p className="dialog-kicker">YOUR ACCOUNT</p><h2 id="student-account-title">Account details</h2><p>Review and update your student profile.</p></div><button className="icon-button" type="button" aria-label="Close account details" onClick={onClose}><X size={19}/></button></div><div className="student-account-summary"><span className="student-account-avatar">{(fullName || 'S').trim().slice(0,1).toUpperCase()}</span><div><strong>{fullName || 'Student'}</strong><small>Student account</small></div></div><div className="credential-summary student-account-credentials"><span>Email address</span><strong>{user.email}</strong><span>Account role</span><strong>Student</strong></div>{error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="assessment-message" role="status">{notice}</p>}<form className="student-profile-form" onSubmit={(event) => void saveProfile(event)}><h3>Profile information</h3><label>Full name<input autoComplete="name" value={fullName} onChange={(event) => setFullName(event.target.value)} required minLength={2} maxLength={160}/></label><label>Phone number <span className="optional-label">Optional</span><input autoComplete="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={32}/></label><div className="dialog-actions"><button className="button-secondary" type="button" disabled={busy} onClick={onClose}>Close</button><button className="button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button></div></form></section></div>;
}

function StudentAssessmentList({ assignmentId }: { assignmentId: string }) {
  const [items, setItems] = useState<StudentAssessment[]>([]);
  const [selected, setSelected] = useState<StudentAssessment | null>(null);
  const [attempt, setAttempt] = useState<StudentAssessmentAttempt | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<AssessmentResult | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const savingRef = useRef(new Map<string, Promise<void>>());
  const submittingRef = useRef(false);
  const timeoutSubmittedRef = useRef(false);
  async function refresh() { setItems(await listStudentAssessments()); }
  useEffect(() => { refresh().catch(() => setError('Assessments could not be loaded.')); }, []);
  const available = items.filter((item) => item.assignmentId === assignmentId);
  async function start(item: StudentAssessment) { setBusy(true); setError(''); setNotice(''); try { const started = await startStudentAssessment(item.id, assignmentId); setSelected(item); setAttempt(started); setAnswers(Object.fromEntries(started.answers.map((answer) => [answer.questionId, answer.selectedOptionIndex]))); setResult(null); savingRef.current.clear(); timeoutSubmittedRef.current = false; } catch (cause) { setError(cause instanceof Error ? cause.message : 'Assessment could not be started.'); await refresh().catch(() => undefined); } finally { setBusy(false); } }
  async function finishAttempt() {
    if (!attempt || submittingRef.current) return;
    submittingRef.current = true; setBusy(true); setError('');
    try {
      await Promise.allSettled([...savingRef.current.values()]);
      const graded = await submitStudentAssessment(attempt.attemptId);
      setResult(graded); setAttempt(null); savingRef.current.clear(); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Assessment could not be submitted.'); }
    finally { submittingRef.current = false; setBusy(false); }
  }
  function selectAnswer(questionId: string, selectedOptionIndex: number) {
    if (!attempt) return;
    const answer = { questionId, selectedOptionIndex };
    setAnswers((current) => ({ ...current, [questionId]: selectedOptionIndex }));
    const prior = savingRef.current.get(questionId) ?? Promise.resolve();
    const saving = prior.catch(() => undefined).then(() => saveStudentAssessmentAnswers(attempt.attemptId, [answer])).catch((cause) => { setError(cause instanceof Error ? cause.message : 'Your answer could not be saved.'); throw cause; });
    savingRef.current.set(questionId, saving);
    void saving.catch(() => undefined);
  }
  async function submit(event: React.FormEvent) { event.preventDefault(); if (!attempt || !selected || Object.keys(answers).length !== selected.questions.length) { setError('Answer each question before submitting.'); return; } await finishAttempt(); }
  async function askRetake() { if (!selected || !result) return; setBusy(true); setError(''); try { await requestStudentRetake(selected.id, assignmentId, result.attemptId); await refresh(); setNotice('Your retake request was sent to your institute administrator.'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Retake request could not be submitted.'); } finally { setBusy(false); } }
  const activeItem = selected ? available.find((item) => item.id === selected.id) : null;
  const attemptAvailable = (item: StudentAssessment) => item.attemptsUsed < item.attemptLimit + item.approvedRetakes;
  useEffect(() => {
    if (!attempt?.deadlineAt || result) { setSecondsLeft(null); return; }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((Date.parse(attempt.deadlineAt!) - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0 && !submittingRef.current && !timeoutSubmittedRef.current) { timeoutSubmittedRef.current = true; void finishAttempt(); }
    };
    tick(); const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [attempt?.attemptId, attempt?.deadlineAt, result]);
  return <section className="student-assessment-section"><div className="student-assessment-heading"><div><p className="auth-eyebrow">CHECK YOUR LEARNING</p><h3>Assessments</h3></div><button className="button-link" onClick={() => { refresh().catch(() => setError('Assessment status could not be refreshed.')); setNotice(''); }}>Refresh status</button></div>{error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="assessment-message" role="status">{notice}</p>}{available.length === 0 ? <p className="student-assessment-empty">No published assessments for this course yet.</p> : available.map((item) => <article className="student-assessment-card" key={item.id}><div><strong>{item.title}</strong><p>{item.questions.length} questions · pass mark {item.passPercent}% · attempts {item.attemptsUsed}/{item.attemptLimit + item.approvedRetakes}{item.durationMinutes ? ` · ${item.durationMinutes} minutes` : ''}</p>{item.latestAttempt && <small className="student-assessment-latest">Latest result: {item.latestAttempt.scorePercent ?? 0}% · {item.latestAttempt.passed ? 'Passed' : 'Not passed'}</small>}{item.attemptHistory.length > 1 && <small className="student-assessment-history">Past results: {item.attemptHistory.slice(1).map((attempt) => `${attempt.scorePercent ?? 0}%${attempt.passed ? ' pass' : ' fail'}`).join(' · ')}</small>}{item.latestRetakeRequest && <small className={`student-retake-status student-retake-${item.latestRetakeRequest.status.toLowerCase()}`}>Retake {item.latestRetakeRequest.status.toLowerCase()}{item.latestRetakeRequest.reviewNote ? ` · ${item.latestRetakeRequest.reviewNote}` : ''}</small>}</div><button className="button-secondary" disabled={busy || !attemptAvailable(item)} onClick={() => void start(item)}>{busy ? 'Starting…' : attemptAvailable(item) ? 'Start' : item.latestRetakeRequest?.status === 'PENDING' ? 'Request pending' : 'Attempts used'}</button></article>)}
    {selected && <div className="student-assessment-overlay"><form className="student-assessment-modal" onSubmit={submit}>{result ? <><button type="button" className="student-assessment-close" onClick={() => { setSelected(null); setResult(null); }}>Close</button><div className="student-assessment-result"><span className={result.passed ? 'assessment-status assessment-published' : 'assessment-status'}>{result.passed ? 'Passed' : 'Not passed'}</span><h3>{result.scorePercent}%</h3><p>{result.correct} of {result.total} correct · pass mark {selected.passPercent}%{result.timedOut ? ' · time expired' : ''}</p>{!result.passed && activeItem && activeItem.attemptsUsed >= activeItem.attemptLimit + activeItem.approvedRetakes && activeItem.latestRetakeRequest?.failedAttemptId !== result.attemptId && <button type="button" className="button-secondary" disabled={busy} onClick={() => void askRetake()}>{busy ? 'Sending…' : 'Request retake'}</button>}{activeItem?.latestRetakeRequest?.failedAttemptId === result.attemptId && <p className="student-retake-result">Retake request {activeItem.latestRetakeRequest.status.toLowerCase()}. {activeItem.latestRetakeRequest.reviewNote ?? ''}</p>}{!result.passed && activeItem && activeItem.attemptsUsed < activeItem.attemptLimit + activeItem.approvedRetakes && <p>You have another approved attempt available.</p>}<button type="button" className="button-primary" onClick={() => { setSelected(null); setResult(null); }}>Done</button></div></> : attempt && <><div className="student-assessment-modal-heading"><div><p className="auth-eyebrow">ASSESSMENT IN PROGRESS</p><h3>{selected.title}</h3></div>{secondsLeft !== null && <strong className="assessment-timer" aria-live="polite">{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</strong>}</div>{selected.instructions && <p>{selected.instructions}</p>}{attempt.questions.map((question, index) => <fieldset className="student-assessment-question" key={question.id}><legend>{index + 1}. {question.prompt}</legend>{question.options.map((option, optionIndex) => <label key={optionIndex}><input type="radio" name={question.id} checked={answers[question.id] === optionIndex} onChange={() => selectAnswer(question.id, optionIndex)}/>{option}</label>)}</fieldset>)}<button className="button-primary" disabled={busy}>{busy ? 'Saving…' : 'Submit assessment'}</button></>}</form></div>}
  </section>;
}

function StudentAiTutor({ assignmentId, lessonId, onOpenSource }: { assignmentId: string; lessonId?: string; onOpenSource: (lessonId: string) => void }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<AiTutorMode>('ask');
  const [result, setResult] = useState<AiTutorAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { let active = true; getAiTutorStatus().then((status) => { if (active) setAvailable(status.available); }).catch(() => { if (active) setAvailable(false); }); return () => { active = false; }; }, []);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError(''); setResult(null);
    const prompt = question.trim() || (mode === 'summary' ? 'Summarize the key ideas from this course.' : mode === 'practice' ? 'Create practice questions from this course.' : '');
    if (prompt.length < 3) { setError('Enter a question about your course notes.'); return; }
    setBusy(true);
    try { setResult(await askAiTutor({ assignmentId, lessonId, question: prompt, mode })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The AI Tutor could not answer. Please try again.'); }
    finally { setBusy(false); }
  }
  return <section className="content-section student-ai-tutor"><div className="student-ai-heading"><div><p className="auth-eyebrow">COURSE SUPPORT</p><h3><Sparkles size={17}/>AI Tutor</h3><p>Get help using notes from this assigned course.</p></div><span className={`report-status ${available ? 'report-status-active' : 'report-status-inactive'}`}>{available === null ? 'Checking' : available ? 'Ready' : 'Setup needed'}</span></div>
    {available === false ? <p className="student-ai-unavailable">The institute has not configured the AI Tutor yet. Ask your administrator to add the Gemini API key in the backend settings.</p> : <><div className="student-ai-modes" role="group" aria-label="AI Tutor action">{([['ask', 'Ask'], ['summary', 'Summarize'], ['practice', 'Practice questions']] as const).map(([value, label]) => <button key={value} type="button" className={mode === value ? 'student-ai-mode active' : 'student-ai-mode'} aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}</div><form className="student-ai-form" onSubmit={(event) => void submit(event)}><label className="sr-only" htmlFor="student-ai-question">Your question</label><textarea id="student-ai-question" value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1000} placeholder={mode === 'ask' ? 'Ask about this course’s lesson notes…' : mode === 'summary' ? 'Optional: choose a topic to summarize…' : 'Optional: choose a topic for practice questions…'} disabled={available !== true} /><button className="button-primary" disabled={available !== true || busy}>{busy ? 'Thinking…' : mode === 'ask' ? 'Ask tutor' : mode === 'summary' ? 'Summarize notes' : 'Make practice questions'}</button></form>{available === null && <p className="student-ai-unavailable">Checking tutor availability…</p>}</>}
    {error && <p className="inline-error" role="alert">{error}</p>}{result && <div className="student-ai-answer" role="status"><h4>{result.mode === 'summary' ? 'Lesson summary' : result.mode === 'practice' ? 'Practice questions' : 'Tutor answer'}</h4><p>{result.answer}</p><div className="student-ai-sources"><strong>Course sources</strong>{result.sources.map((source) => <button type="button" key={source.lessonId} onClick={() => onOpenSource(source.lessonId)}>{source.moduleTitle} · {source.lessonTitle}</button>)}</div></div>}
    <small className="student-ai-privacy">Answers use published lesson notes from this course. Questions are sent securely to the configured Gemini service.</small>
  </section>;
}

function Dashboard({ onAddStudent, onNavigate }: { onAddStudent: () => void; onNavigate: (page: PageId) => void }) {
  const [studentCount, setStudentCount] = useState<number | null>(null);
  const [accessCount, setAccessCount] = useState<number | null>(null);
  const [pendingPaymentCount, setPendingPaymentCount] = useState<number | null>(null);
  const [publishedCourseCount, setPublishedCourseCount] = useState<number | null>(null);
  const [recentActivity, setRecentActivity] = useState<Array<{ id: string; title: string; detail: string; date: string; page: PageId }>>([]);
  useEffect(() => {
    let active = true;
    Promise.allSettled([listStudents(), listAssignments(), listCourses({ status: 'PUBLISHED' }), getPaymentSummary(), listPaymentOrders()]).then((results) => {
      if (!active) return;
      const [students, assignments, courses, payments, orders] = results;
      if (students.status === 'fulfilled') setStudentCount(students.value.total);
      if (assignments.status === 'fulfilled') setAccessCount(assignments.value.total);
      if (courses.status === 'fulfilled') setPublishedCourseCount(courses.value.total);
      if (payments.status === 'fulfilled') setPendingPaymentCount(payments.value.pending);
      const activity = [
        ...(students.status === 'fulfilled' ? students.value.students.map((student) => ({ id: `student-${student.id}`, title: 'Student account added', detail: `${student.studentProfile?.fullName ?? 'Student'} · ${student.email}`, date: student.createdAt, page: 'students' as const })) : []),
        ...(orders.status === 'fulfilled' ? orders.value.map((order) => ({ id: `order-${order.id}`, title: order.status === 'COMPLETED' ? 'Payment confirmed' : 'Payment link created', detail: `${order.fullName} · ${order.course.title}`, date: order.paidAt ?? order.createdAt, page: 'payments' as const })) : []),
      ].sort((left, right) => new Date(right.date).getTime() - new Date(left.date).getTime()).slice(0, 5);
      setRecentActivity(activity);
    });
    return () => { active = false; };
  }, []);
  const metrics = [
    { title: 'Students', value: studentCount === null ? '—' : studentCount.toLocaleString('en-IN'), note: 'Accounts in your institute', icon: Users },
    { title: 'Published courses', value: publishedCourseCount === null ? '—' : publishedCourseCount.toLocaleString('en-IN'), note: 'Available in the student portal', icon: BookOpen },
    { title: 'Course access', value: accessCount === null ? '—' : accessCount.toLocaleString('en-IN'), note: 'Access records across students', icon: GraduationCap },
    { title: 'Pending payments', value: pendingPaymentCount === null ? '—' : pendingPaymentCount.toLocaleString('en-IN'), note: 'Awaiting confirmation', icon: CreditCard },
  ];

  return <>
    <div className="page-heading">
      <div><h1>Dashboard</h1></div>
      <button className="button-primary add-student-button" onClick={onAddStudent}><Plus size={17}/><span>Add student</span></button>
    </div>

    <div className="metric-grid" aria-label="Institute summary">
    {metrics.map((metric) => { const Icon = metric.icon; return <article className="metric-card" key={metric.title}><div className="metric-card-heading"><span className="metric-icon"><Icon size={18}/></span><div className="metric-title">{metric.title}</div></div><div className="metric-value">{metric.value}</div><p>{metric.note}</p></article>; })}
    </div>

    <section className="content-section dashboard-quick-actions">
      <div className="section-heading"><div><h2>Quick actions</h2><p>Jump to common institute tasks.</p></div></div>
      <div className="dashboard-shortcuts">
        <button type="button" className="dashboard-shortcut" onClick={() => onNavigate('payments')}><span className="dashboard-shortcut-icon"><CreditCard size={17}/></span><span>Create payment link</span><ArrowRight size={16}/></button>
        <button type="button" className="dashboard-shortcut" onClick={() => onNavigate('courses')}><span className="dashboard-shortcut-icon"><BookOpen size={17}/></span><span>Manage courses</span><ArrowRight size={16}/></button>
        <button type="button" className="dashboard-shortcut" onClick={() => onNavigate('students')}><span className="dashboard-shortcut-icon"><Users size={17}/></span><span>Student directory</span><ArrowRight size={16}/></button>
      </div>
    </section>

    <section className="content-section activity-section">
      <div className="section-heading"><div><h2>Recent activity</h2><p>Latest student and payment updates.</p></div><button className="button-link" onClick={() => onNavigate('students')}>Open students <ArrowRight size={15}/></button></div>
      {recentActivity.length === 0 ? <div className="empty-activity"><div className="empty-icon"><Activity size={19}/></div><div><strong>No activity yet</strong><p>New student accounts and payment links will appear here.</p></div></div> : <div className="dashboard-activity-list">{recentActivity.map((item) => <button className="dashboard-activity-row" type="button" key={item.id} onClick={() => onNavigate(item.page)}><span className="dashboard-activity-icon">{item.page === 'payments' ? <CreditCard size={16}/> : <Users size={16}/>}</span><span className="dashboard-activity-copy"><strong>{item.title}</strong><small>{item.detail}</small></span><time dateTime={item.date}>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(item.date))}</time></button>)}</div>}
    </section>
  </>;
}

function RetakeRequestsPage() {
  const [requests, setRequests] = useState<RetakeRequestRecord[]>([]);
  const [status, setStatus] = useState<'ALL' | RetakeRequestRecord['status']>('PENDING');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  async function refresh() { setLoading(true); try { setRequests(await listRetakeRequests(status === 'ALL' ? undefined : status)); setError(''); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Retake requests could not be loaded.'); } finally { setLoading(false); } }
  useEffect(() => { void refresh(); }, [status]);
  async function decide(item: RetakeRequestRecord, decision: 'APPROVED' | 'REJECTED') { setBusyId(item.id); setError(''); try { await decideRetakeRequest(item.id, decision, notes[item.id]); await refresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Decision could not be saved.'); } finally { setBusyId(''); } }
  return <><div className="page-heading section-page-heading"><div><p className="date-label">STUDENT ASSESSMENTS</p><h1>Retake requests</h1><p className="page-description">Review failed assessment requests before another attempt is allowed.</p></div><select className="report-filter" value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="PENDING">Pending</option><option value="ALL">All requests</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option></select></div>
    {error && <p className="inline-error" role="alert">{error}</p>}{loading ? <section className="content-section assessment-empty">Loading retake requests…</section> : requests.length === 0 ? <section className="content-section assessment-empty"><Activity size={23}/><h2>No {status.toLowerCase()} requests</h2><p>Student requests will appear here after a failed assessment attempt.</p></section> : <div className="assessment-list">{requests.map((item) => <section className="content-section retake-card" key={item.id}><div className="assessment-card-heading"><div><span className={`assessment-status assessment-${item.status.toLowerCase()}`}>{item.status.toLowerCase()}</span><h2>{item.student.studentProfile?.fullName ?? 'Student'}</h2><p>{item.student.email} · {item.assessment.course.title} · {item.assessment.title}</p><small>Failed score: {item.failedAttempt.scorePercent ?? 0}% · Requested {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(item.requestedAt))}</small>{item.reviewNote && <p className="retake-review-note">Admin note: {item.reviewNote}</p>}</div>{item.status !== 'APPROVED' && <div className="assessment-actions">{item.status === 'PENDING' && <button className="button-danger" disabled={busyId === item.id} onClick={() => decide(item, 'REJECTED')}>Reject</button>}<button className="button-primary" disabled={busyId === item.id} onClick={() => decide(item, 'APPROVED')}>{busyId === item.id ? 'Saving…' : item.status === 'REJECTED' ? 'Change to approved' : 'Approve retake'}</button></div>}</div>{item.status !== 'APPROVED' && <input className="retake-note-input" maxLength={500} value={notes[item.id] ?? ''} onChange={(event) => setNotes((current) => ({ ...current, [item.id]: event.target.value }))} placeholder="Optional note for the student"/>}</section>)}</div>}
  </>;
}

function CertificatesPage() {
  const [rows, setRows] = useState<CertificateRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [history, setHistory] = useState<Array<string | undefined>>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  async function refresh(pageCursor = cursor) { setLoading(true); try { const result = await listCertificates(pageCursor); setRows(result.rows); setTotal(result.total); setNextCursor(result.nextCursor); setError(''); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Certificates could not be loaded.'); } finally { setLoading(false); } }
  useEffect(() => { void refresh(undefined); }, []);
  async function issue(row: CertificateRecord) { if (!window.confirm(`Issue a certificate for ${row.student.studentProfile?.fullName ?? row.student.email} in ${row.course.title}?`)) return; setBusyId(row.id); setError(''); try { await issueCertificate(row.id); await refresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Certificate could not be issued.'); } finally { setBusyId(''); } }
  async function revoke(row: CertificateRecord) { const reason = window.prompt('Reason for revoking this certificate (at least 10 characters):'); if (!reason) return; if (reason.trim().length < 10) { setError('Enter a revocation reason with at least 10 characters.'); return; } setBusyId(row.id); setError(''); try { await revokeCertificate(row.certificate!.id, reason.trim()); await refresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Certificate could not be revoked.'); } finally { setBusyId(''); } }
  return <><div className="page-heading section-page-heading"><div><p className="date-label">STUDENT ACHIEVEMENT</p><h1>Certificates</h1><p className="page-description">Issue certificates after students finish published lessons and pass course assessments.</p></div></div>{error && <p className="inline-error" role="alert">{error}</p>}<section className="content-section certificate-section"><div className="section-heading"><div><h2>Certificate eligibility</h2><p>{total} student course assignments across certificate-enabled courses</p></div></div>{loading ? <div className="report-empty">Checking course completion…</div> : rows.length === 0 ? <div className="report-empty"><Award size={24}/><p>No certificate courses set up yet. Turn on “Offer certificates” in the course settings.</p></div> : <div className="student-table-wrap"><table className="student-table report-table certificate-table"><thead><tr><th>Student</th><th>Course</th><th>Lessons</th><th>Assessments</th><th>Certificate</th><th>Manage</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.student.studentProfile?.fullName ?? 'Student'}</strong><small>{row.student.email}</small></td><td>{row.course.title}</td><td>{row.completedLessons}/{row.lessonCount} complete</td><td>{row.assessmentsPassed ? 'Passed' : row.assessmentsRequired ? 'Not passed' : 'None required'}</td><td>{row.certificate ? <><span className={`report-status ${row.certificate.status === 'ISSUED' ? 'report-status-active' : 'report-status-inactive'}`}>{row.certificate.status.toLowerCase()}</span><small>{row.certificate.certificateNumber}</small></> : row.eligible ? <span className="report-status report-status-active">Eligible</span> : <span className="report-status report-status-inactive">In progress</span>}</td><td>{row.certificate?.status === 'ISSUED' ? <button className="button-danger" disabled={busyId === row.id} onClick={() => void revoke(row)}>Revoke</button> : !row.certificate && row.eligible ? <button className="button-primary" disabled={busyId === row.id} onClick={() => void issue(row)}>{busyId === row.id ? 'Issuing…' : 'Issue certificate'}</button> : '—'}</td></tr>)}</tbody></table></div>}<div className="report-pagination"><span>Showing {rows.length} of {total}</span>{history.length > 0 && <button className="button-secondary" onClick={() => { const previous = history.at(-1); setHistory((items) => items.slice(0, -1)); setCursor(previous); void refresh(previous); }}>Previous</button>}{nextCursor && <button className="button-secondary" onClick={() => { setHistory((items) => [...items, cursor]); setCursor(nextCursor); void refresh(nextCursor); }}>Next</button>}</div></section></>;
}

function StudentCertificateList() {
  const [fullName, setFullName] = useState('Student');
  const [certificates, setCertificates] = useState<StudentCertificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => { listStudentCertificates().then((result) => { setFullName(result.fullName); setCertificates(result.certificates); }).catch((cause) => setError(cause instanceof Error ? cause.message : 'Certificates could not be loaded.')).finally(() => setLoading(false)); }, []);
  function download(certificate: StudentCertificate) {
    const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
    const issued = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(certificate.issuedAt));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="850" viewBox="0 0 1200 850"><rect width="1200" height="850" fill="#fbfaf6"/><rect x="38" y="38" width="1124" height="774" rx="8" fill="none" stroke="#17324e" stroke-width="3"/><rect x="55" y="55" width="1090" height="740" rx="5" fill="none" stroke="#c29a5b" stroke-width="1.5"/><text x="600" y="155" text-anchor="middle" font-family="Georgia,serif" font-size="28" letter-spacing="5" fill="#17324e">VAISHNORA INSTITUTE</text><path d="M390 190H810" stroke="#c29a5b" stroke-width="2"/><text x="600" y="285" text-anchor="middle" font-family="Georgia,serif" font-size="58" fill="#17324e">Certificate of Completion</text><text x="600" y="365" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" fill="#637487">This certificate is presented to</text><text x="600" y="450" text-anchor="middle" font-family="Georgia,serif" font-size="48" fill="#243e59">${xml(fullName)}</text><path d="M275 475H925" stroke="#c29a5b" stroke-width="1"/><text x="600" y="535" text-anchor="middle" font-family="Arial,sans-serif" font-size="20" fill="#637487">for successfully completing</text><text x="600" y="595" text-anchor="middle" font-family="Georgia,serif" font-size="34" fill="#17324e">${xml(certificate.course.title)}</text><text x="600" y="680" text-anchor="middle" font-family="Arial,sans-serif" font-size="17" fill="#637487">Issued ${xml(issued)}</text><text x="600" y="730" text-anchor="middle" font-family="Arial,sans-serif" font-size="15" fill="#637487">Certificate ID: ${xml(certificate.certificateNumber)}</text></svg>`;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })); const link = document.createElement('a'); link.href = url; link.download = `${certificate.certificateNumber}.svg`; link.click(); URL.revokeObjectURL(url);
  }
  return <section className="student-certificate-section"><div><p className="auth-eyebrow">ACHIEVEMENTS</p><h2>My certificates</h2></div>{error && <p className="auth-error" role="alert">{error}</p>}{loading ? <p>Loading certificates…</p> : certificates.length === 0 ? <p className="student-assessment-empty">No certificates issued yet. Complete a certificate course to become eligible.</p> : certificates.map((certificate) => <article className="student-certificate-card" key={certificate.id}><span className="student-certificate-icon"><Award size={19}/></span><div><strong>{certificate.course.title}</strong><small>{certificate.certificateNumber} · {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(certificate.issuedAt))}</small>{certificate.status === 'REVOKED' && <small className="student-retake-rejected">Revoked · {certificate.revocationReason}</small>}</div><span className={`report-status ${certificate.status === 'ISSUED' ? 'report-status-active' : 'report-status-inactive'}`}>{certificate.status.toLowerCase()}</span>{certificate.status === 'ISSUED' && <button className="button-secondary" onClick={() => download(certificate)}>Download SVG</button>}</article>)}</section>;
}

function AssessmentsPage() {
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [assessments, setAssessments] = useState<AssessmentRecord[]>([]);
  const [courseId, setCourseId] = useState('');
  const [title, setTitle] = useState('');
  const [passPercent, setPassPercent] = useState('60');
  const [attemptLimit, setAttemptLimit] = useState('1');
  const [durationMinutes, setDurationMinutes] = useState('');
  const [questionFor, setQuestionFor] = useState('');
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState(['', '', '', '']);
  const [correctOptionIndex, setCorrectOptionIndex] = useState('0');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function refresh() { const [coursePage, items] = await Promise.all([listCourses(), listAssessments()]); setCourses(coursePage.courses); setAssessments(items); if (!courseId) setCourseId(coursePage.courses.find((course) => course.status === 'PUBLISHED')?.id ?? ''); }
  useEffect(() => { refresh().catch(() => setError('Could not load assessments.')); }, []);
  async function create(event: React.FormEvent) { event.preventDefault(); if (!courseId || !title.trim()) return; setBusy(true); setError(''); setMessage(''); try { await createAssessment({ courseId, title: title.trim(), passPercent: Number(passPercent), attemptLimit: Number(attemptLimit), durationMinutes: durationMinutes ? Number(durationMinutes) : null }); setTitle(''); await refresh(); setMessage('Assessment created as a draft. Add questions before publishing.'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not create assessment.'); } finally { setBusy(false); } }
  async function saveQuestion(event: React.FormEvent) { event.preventDefault(); const lastFilled = options.reduce((last, value, index) => value.trim() ? index : last, -1); const filteredOptions = options.map((option) => option.trim()).filter(Boolean); if (filteredOptions.length < 2) { setError('Add at least two answer options.'); return; } if (options.slice(0, lastFilled + 1).some((value) => !value.trim())) { setError('Fill answer options in order without gaps.'); return; } setBusy(true); setError(''); setMessage(''); try { await addAssessmentQuestion(questionFor, { prompt: prompt.trim(), options: filteredOptions, correctOptionIndex: Number(correctOptionIndex) }); setPrompt(''); setOptions(['', '', '', '']); setQuestionFor(''); await refresh(); setMessage('Question added.'); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not add question.'); } finally { setBusy(false); } }
  async function changeStatus(item: AssessmentRecord, status: AssessmentRecord['status']) { setBusy(true); setError(''); try { await setAssessmentStatus(item.id, status); await refresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update assessment.'); } finally { setBusy(false); } }
  const publishedCourses = courses.filter((course) => course.status === 'PUBLISHED');
  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">COURSE LEARNING</p><h1>Assessments</h1><p className="page-description">Create short course quizzes, set a pass mark, and publish when they’re ready.</p></div></div>
    <section className="content-section assessment-create"><div className="section-heading"><div><h2>Create an assessment</h2><p>Assessments are attached to a published course.</p></div></div><form className="assessment-create-form" onSubmit={create}><label>Assessment title<input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Module 1 checkpoint" required maxLength={180}/></label><label>Course<select value={courseId} onChange={(event) => setCourseId(event.target.value)} required><option value="">Select published course</option>{publishedCourses.map((course) => <option value={course.id} key={course.id}>{course.title}</option>)}</select></label><label>Pass mark (%)<input type="number" min="1" max="100" value={passPercent} onChange={(event) => setPassPercent(event.target.value)} required/></label><label>Attempts before retake<input type="number" min="1" max="20" value={attemptLimit} onChange={(event) => setAttemptLimit(event.target.value)} required/></label><label>Timer (minutes)<input type="number" min="1" max="600" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} placeholder="No timer"/></label><button className="button-primary" disabled={busy || !publishedCourses.length}><Plus size={16}/>Create draft</button></form>{!publishedCourses.length && <p className="assessment-hint">Publish a course before creating an assessment.</p>}</section>
    {error && <p className="inline-error" role="alert">{error}</p>}{message && <p className="assessment-message" role="status">{message}</p>}
    <div className="assessment-list">{assessments.map((item) => <section className="content-section assessment-card" key={item.id}><div className="assessment-card-heading"><div><span className={`assessment-status assessment-${item.status.toLowerCase()}`}>{item.status.toLowerCase()}</span><h2>{item.title}</h2><p>{item.course.title} · {item.questions.length} questions · {item._count.attempts} attempts · pass mark {item.passPercent}% · {item.attemptLimit} initial attempt{item.attemptLimit === 1 ? '' : 's'}{item.durationMinutes ? ` · ${item.durationMinutes} min timer` : ' · no timer'}</p></div><div className="assessment-actions">{item.status === 'DRAFT' && <button className="button-secondary" onClick={() => { setQuestionFor(item.id); setError(''); }}>Add question</button>}{item.status === 'DRAFT' && item.questions.length > 0 && <button className="button-primary" disabled={busy} onClick={() => changeStatus(item, 'PUBLISHED')}>Publish</button>}{item.status === 'PUBLISHED' && <button className="button-secondary" disabled={busy} onClick={() => changeStatus(item, 'DRAFT')}>Unpublish</button>}</div></div>
      {item.questions.map((question, index) => <div className="assessment-question-row" key={question.id}><strong>{index + 1}. {question.prompt}</strong><small>{question.options.length} options · correct answer set</small></div>)}
      {questionFor === item.id && <form className="assessment-question-form" onSubmit={saveQuestion}><label>Question<input value={prompt} onChange={(event) => setPrompt(event.target.value)} required placeholder="Write the question"/></label><div className="assessment-option-grid">{options.map((option, index) => <label key={index}>Option {index + 1}<input value={option} onChange={(event) => setOptions((current) => current.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} placeholder={`Answer option ${index + 1}`}/></label>)}</div><label>Correct answer<select value={correctOptionIndex} onChange={(event) => setCorrectOptionIndex(event.target.value)}>{options.map((option, index) => option.trim() && <option value={index} key={index}>{option}</option>)}</select></label><div className="assessment-actions"><button className="button-secondary" type="button" onClick={() => setQuestionFor('')}>Cancel</button><button className="button-primary" disabled={busy}>Save question</button></div></form>}
    </section>)}{!assessments.length && <section className="content-section assessment-empty"><ClipboardCheck size={24}/><h2>No assessments yet</h2><p>Create a draft above, add questions, then publish it for students.</p></section>}</div>
    <AssessmentResultsPanel assessments={assessments}/>
  </>;
}

function AssessmentResultsPanel({ assessments }: { assessments: AssessmentRecord[] }) {
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<AssessmentResultRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageCursor, setPageCursor] = useState<string | undefined>();
  const [history, setHistory] = useState<Array<string | undefined>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => { let current = true; setLoading(true); setError(''); listAssessmentResults(pageCursor, filter || undefined).then((data) => { if (current) { setRows(data.rows); setTotal(data.total); setNextCursor(data.nextCursor); } }).catch((cause) => { if (current) setError(cause instanceof Error ? cause.message : 'Assessment results could not be loaded.'); }).finally(() => { if (current) setLoading(false); }); return () => { current = false; }; }, [pageCursor, filter]);
  return <section className="content-section assessment-results-section"><div className="section-heading report-heading"><div><h2>Assessment results</h2><p>{total} submitted attempts · newest first</p></div><select className="report-filter" value={filter} onChange={(event) => { setHistory([]); setPageCursor(undefined); setFilter(event.target.value); }}><option value="">All assessments</option>{assessments.map((assessment) => <option key={assessment.id} value={assessment.id}>{assessment.title}</option>)}</select></div>{error && <p className="inline-error" role="alert">{error}</p>}{loading ? <div className="report-empty">Loading results…</div> : rows.length === 0 ? <div className="report-empty">No submitted assessment results yet.</div> : <div className="student-table-wrap"><table className="student-table report-table"><thead><tr><th>Student</th><th>Assessment</th><th>Course</th><th>Score</th><th>Submitted</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.student.studentProfile?.fullName ?? 'Student'}</strong><small>{row.student.email}</small></td><td>{row.assessment.title}</td><td>{row.assessment.course.title}</td><td><span className={`report-status ${row.passed ? 'report-status-active' : 'report-status-inactive'}`}>{row.scorePercent ?? 0}% · {row.passed ? 'Passed' : 'Failed'}</span>{row.timedOut && <small>Timed out</small>}</td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(row.submittedAt))}</td></tr>)}</tbody></table></div>}<div className="report-pagination"><span>Showing {rows.length} of {total}</span>{history.length > 0 && <button className="button-secondary" onClick={() => { setPageCursor(history.at(-1)); setHistory((items) => items.slice(0, -1)); }}>Previous</button>}{nextCursor && <button className="button-secondary" onClick={() => { setHistory((items) => [...items, pageCursor]); setPageCursor(nextCursor); }}>Next</button>}</div></section>;
}

function AiTutorUsagePanel() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<AiTutorUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setLoading(true); setError('');
    getAiTutorUsageReport(days).then((result) => { if (live) setReport(result); }).catch((cause) => { if (live) setError(cause instanceof Error ? cause.message : 'AI Tutor usage could not be loaded.'); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [days]);
  const formatUsd = (amount: number | null) => amount === null ? 'Set Gemini rates' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(amount);
  const total = report?.totals;
  return <>
    <div className="section-heading report-heading ai-usage-heading"><div><h2>AI Tutor usage</h2><p>Provider usage totals grouped by day, model and action. Student questions and answers are not shown.</p></div><select className="report-filter" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="AI Tutor reporting period"><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {loading && !report ? <section className="content-section report-empty">Loading AI Tutor usage…</section> : <>
      <div className="metric-grid report-metrics ai-usage-metrics">{[
        { label: 'Tutor requests', value: total?.requestCount ?? '—' },
        { label: 'Input tokens', value: total?.inputTokens.toLocaleString('en-IN') ?? '—' },
        { label: 'Output tokens', value: total?.outputTokens.toLocaleString('en-IN') ?? '—' },
        { label: 'Estimated provider cost', value: formatUsd(total?.estimatedCostUsd ?? null) },
      ].map((card) => <section className="metric-card" key={card.label}><span className="metric-title">{card.label}</span><div className="metric-value ai-usage-metric-value">{card.value}</div></section>)}</div>
      {report && !report.costConfigured && <p className="ai-usage-note">Add the current Gemini input and output rates in backend/.env to show estimated USD cost. Token usage still appears below.</p>}
      {Boolean(total?.unmeteredRequests) && <p className="ai-usage-note">{total?.unmeteredRequests} earlier request{total?.unmeteredRequests === 1 ? '' : 's'} did not include token counts from Gemini, so they are excluded from token totals.</p>}
      <section className="content-section report-section ai-usage-table-section"><div className="section-heading report-heading"><div><h3>Daily usage</h3><p>{report?.rows.length ?? 0} daily model and action groups</p></div></div>{loading ? <div className="report-empty">Refreshing usage…</div> : !report?.rows.length ? <div className="report-empty">No AI Tutor requests in this period.</div> : <div className="student-table-wrap"><table className="student-table report-table ai-usage-table"><thead><tr><th>Date</th><th>Model</th><th>Action</th><th>Requests</th><th>Input tokens</th><th>Output tokens</th><th>Estimate</th></tr></thead><tbody>{report.rows.map((row, index) => <tr key={`${row.day}-${row.model}-${row.mode}-${index}`}><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(row.day))}</td><td>{row.model}</td><td>{row.mode}</td><td>{row.requestCount.toLocaleString('en-IN')}</td><td>{row.inputTokens.toLocaleString('en-IN')}</td><td>{row.outputTokens.toLocaleString('en-IN')}</td><td>{formatUsd(row.estimatedCostUsd)}</td></tr>)}</tbody></table></div>}</section>
    </>}
  </>;
}

function ReportsPage() {
  const [reportTab, setReportTab] = useState<'learning' | 'payments' | 'assessments' | 'ai-tutor'>('learning');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<LearningReportRow[]>([]);
  const [summary, setSummary] = useState<LearningReportSummary | null>(null);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pageCursor, setPageCursor] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [cursorHistory, setCursorHistory] = useState<Array<string | undefined>>([]);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrder[]>([]);
  const [paymentSummary, setPaymentSummary] = useState<{ total: number; pending: number; completed: number; paidNeedsReview: number; collectedMinor: string; approvedPayments: number } | null>(null);
  const [assessmentRows, setAssessmentRows] = useState<AssessmentResultRecord[]>([]);
  const [assessmentTotal, setAssessmentTotal] = useState(0);
  const [assessmentCursor, setAssessmentCursor] = useState<string | undefined>();
  const [assessmentNext, setAssessmentNext] = useState<string | null>(null);
  const [assessmentHistory, setAssessmentHistory] = useState<Array<string | undefined>>([]);
  const [auxLoading, setAuxLoading] = useState(false);
  const [auxError, setAuxError] = useState('');
  useEffect(() => { getLearningReportSummary().then(setSummary).catch(() => setError('Could not load report summary.')); }, []);
  useEffect(() => {
    let live = true;
    setLoading(true); setError('');
    getLearningReport(search, pageCursor).then((result) => { if (live) { setRows(result.rows); setTotal(result.total); setNextCursor(result.nextCursor); } }).catch(() => { if (live) setError('Could not load report data. Please try again.'); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [search, pageCursor]);
  useEffect(() => { let live = true; Promise.all([listPaymentOrders(), getPaymentSummary()]).then(([orders, totals]) => { if (live) { setPaymentOrders(orders); setPaymentSummary(totals); } }).catch(() => { if (live) setAuxError('Could not load payment report.'); }); return () => { live = false; }; }, []);
  useEffect(() => { let live = true; setAuxLoading(true); listAssessmentResults(assessmentCursor).then((result) => { if (live) { setAssessmentRows(result.rows); setAssessmentTotal(result.total); setAssessmentNext(result.nextCursor); } }).catch(() => { if (live) setAuxError('Could not load assessment report.'); }).finally(() => { if (live) setAuxLoading(false); }); return () => { live = false; }; }, [assessmentCursor]);
  function applySearch(event: React.FormEvent) { event.preventDefault(); setCursorHistory([]); setPageCursor(undefined); setSearch(query.trim()); }
  async function exportCsv() {
    const cell = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const allRows: LearningReportRow[] = [];
    let cursor: string | undefined;
    do { const result = await getLearningReport(search, cursor); allRows.push(...result.rows); cursor = result.nextCursor ?? undefined; } while (cursor);
    const lines = [['Student', 'Email', 'Course', 'Student status', 'Access status', 'Access expires', 'Lessons completed', 'Completion percent'], ...allRows.map((row) => [row.studentName, row.email, row.courseTitle, row.studentStatus, row.isAccessActive ? 'Active' : row.accessStatus, new Date(row.expiresAt).toLocaleDateString('en-IN'), `${row.completedLessons}/${row.totalLessons}`, row.completionPercent])];
    const blob = new Blob([lines.map((line) => line.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'vaishnora-learning-report.csv'; link.click(); URL.revokeObjectURL(url);
  }
  const cards = summary ? [{ label: 'Total students', value: summary.students }, { label: 'Active accounts', value: summary.activeStudents }, { label: 'Active course access', value: summary.activeAccess }, { label: 'Expiring in 7 days', value: summary.expiringSoon }] : [];
  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">ADMINISTRATION</p><h1>Reports</h1><p className="page-description">Learning, payments, assessments and AI Tutor usage.</p></div>{reportTab === 'learning' && <button className="button-secondary report-export" onClick={exportCsv} disabled={!rows.length}><Download size={16}/>Export CSV</button>}</div>
    <div className="report-tabs" role="tablist" aria-label="Report categories">{([['learning', 'Learning progress'], ['payments', 'Payments'], ['assessments', 'Assessments'], ['ai-tutor', 'AI Tutor usage']] as const).map(([id, label]) => <button key={id} role="tab" aria-selected={reportTab === id} className={reportTab === id ? 'report-tab active' : 'report-tab'} onClick={() => setReportTab(id)}>{label}</button>)}</div>
    {reportTab === 'learning' && <><div className="metric-grid report-metrics">{cards.map((card) => <section className="metric-card" key={card.label}><span className="metric-title">{card.label}</span><div className="metric-value">{card.value}</div></section>)}</div>
    <section className="content-section report-section"><div className="section-heading report-heading"><div><h2>Student course progress</h2><p>{total} course access records</p></div><form className="report-search" onSubmit={applySearch}><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search student or course" aria-label="Search student or course"/><button type="submit">Search</button></form></div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {loading ? <div className="report-empty">Loading report…</div> : rows.length === 0 ? <div className="report-empty">No course access records found.</div> : <div className="student-table-wrap"><table className="student-table report-table"><thead><tr><th>Student</th><th>Course</th><th>Progress</th><th>Access</th><th>Expires</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.studentName}</strong><small>{row.email}</small></td><td>{row.courseTitle}</td><td><strong>{row.completedLessons}/{row.totalLessons} lessons</strong><small>{row.completionPercent}% complete</small></td><td><span className={`report-status ${row.isAccessActive ? 'report-status-active' : 'report-status-inactive'}`}>{row.isAccessActive ? 'Active' : row.accessStatus.toLowerCase()}</span><small>{row.studentStatus === 'ACTIVE' ? 'Account active' : 'Account disabled'}</small></td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(row.expiresAt))}</td></tr>)}</tbody></table></div>}
      <div className="report-pagination"><span>Showing {rows.length} of {total}</span>{cursorHistory.length > 0 && <button className="button-secondary" onClick={() => { setPageCursor(cursorHistory[cursorHistory.length - 1]); setCursorHistory((history) => history.slice(0, -1)); }}>Previous</button>}{nextCursor && <button className="button-secondary" onClick={() => { setCursorHistory((history) => [...history, pageCursor]); setPageCursor(nextCursor); }}>Next</button>}</div>
    </section></>}
    {reportTab === 'payments' && <><div className="metric-grid report-metrics">{[{ label: 'Collected (INR)', value: `₹${(Number(paymentSummary?.collectedMinor ?? 0) / 100).toLocaleString('en-IN')}` }, { label: 'Approved payments', value: paymentSummary?.approvedPayments ?? '—' }, { label: 'Open payment links', value: paymentSummary?.pending ?? '—' }, { label: 'Paid, awaiting activation', value: paymentSummary?.paidNeedsReview ?? '—' }].map((card) => <section className="metric-card" key={card.label}><span className="metric-title">{card.label}</span><div className="metric-value">{card.value}</div></section>)}</div><section className="content-section report-section"><div className="section-heading report-heading"><div><h2>Payment links</h2><p>Most recent {paymentOrders.length} payment records</p></div></div>{auxError && <p className="inline-error" role="alert">{auxError}</p>}<div className="student-table-wrap"><table className="student-table report-table"><thead><tr><th>Student</th><th>Course</th><th>Amount</th><th>Status</th><th>Created</th></tr></thead><tbody>{paymentOrders.map((order) => <tr key={order.id}><td><strong>{order.fullName}</strong><small>{order.email}</small></td><td>{order.course.title}<small>{order.durationMonths} months access</small></td><td>₹{(Number(order.amountMinor) / 100).toLocaleString('en-IN')}</td><td><span className={`report-status ${order.status === 'COMPLETED' ? 'report-status-active' : 'report-status-inactive'}`}>{order.status === 'COMPLETED' ? 'Completed' : order.status === 'PAID' ? 'Paid · review' : order.status.toLowerCase()}</span></td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(order.createdAt))}</td></tr>)}</tbody></table></div>{paymentOrders.length === 0 && <div className="report-empty">No payment links created yet.</div>}</section></>}
    {reportTab === 'assessments' && <section className="content-section report-section"><div className="section-heading report-heading"><div><h2>Assessment performance</h2><p>{assessmentTotal} submitted attempts · newest first</p></div></div>{auxError && <p className="inline-error" role="alert">{auxError}</p>}{auxLoading ? <div className="report-empty">Loading assessment results…</div> : assessmentRows.length === 0 ? <div className="report-empty">No assessment results yet.</div> : <div className="student-table-wrap"><table className="student-table report-table"><thead><tr><th>Student</th><th>Assessment</th><th>Course</th><th>Score</th><th>Submitted</th></tr></thead><tbody>{assessmentRows.map((row) => <tr key={row.id}><td><strong>{row.student.studentProfile?.fullName ?? 'Student'}</strong><small>{row.student.email}</small></td><td>{row.assessment.title}</td><td>{row.assessment.course.title}</td><td><span className={`report-status ${row.passed ? 'report-status-active' : 'report-status-inactive'}`}>{row.scorePercent ?? 0}% · {row.passed ? 'Passed' : 'Failed'}</span>{row.timedOut && <small>Timed out</small>}</td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(row.submittedAt))}</td></tr>)}</tbody></table></div>}<div className="report-pagination"><span>Showing {assessmentRows.length} of {assessmentTotal}</span>{assessmentHistory.length > 0 && <button className="button-secondary" onClick={() => { setAssessmentCursor(assessmentHistory.at(-1)); setAssessmentHistory((history) => history.slice(0, -1)); }}>Previous</button>}{assessmentNext && <button className="button-secondary" onClick={() => { setAssessmentHistory((history) => [...history, assessmentCursor]); setAssessmentCursor(assessmentNext); }}>Next</button>}</div></section>}
    {reportTab === 'ai-tutor' && <AiTutorUsagePanel/>}
  </>;
}

function SettingsPage() {
  const [rows, setRows] = useState<Array<{ id: string; action: string; targetType: string; targetId: string | null; createdAt: string; actor: { email: string } | null }>>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  async function load(pageCursor?: string, append = false) {
    setLoading(true); setError('');
    try { const result = await getAdminActivity(pageCursor); setRows((current) => append ? [...current, ...result.rows] : result.rows); setNextCursor(result.nextCursor); setCursor(pageCursor); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Activity history could not be loaded.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">ADMINISTRATION</p><h1>Settings</h1><p className="page-description">Security information and a record of important institute changes.</p></div></div>
    <section className="content-section settings-security-card"><div className="settings-security-icon"><ShieldCheck size={21}/></div><div><h2>Account security</h2><p>Admin pages require an active server session and administrator access. Passwords are stored as secure hashes, and student password resets revoke their existing sessions.</p></div></section>
    <AdminMfaSettings/>
    <section className="content-section report-section settings-activity"><div className="section-heading report-heading"><div><h2>Recent admin activity</h2><p>Change history for student, course, payment and access actions.</p></div><button className="button-secondary" onClick={() => void load()}>Refresh</button></div>
      {error && <p className="inline-error" role="alert">{error}</p>}{loading && rows.length === 0 ? <div className="report-empty">Loading activity…</div> : rows.length === 0 ? <div className="report-empty">No recorded admin activity yet.</div> : <div className="student-table-wrap"><table className="student-table report-table"><thead><tr><th>Action</th><th>Target</th><th>Admin</th><th>Date and time</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.action.replaceAll('.', ' · ').replaceAll('_', ' ').replaceAll('-', ' ')}</strong></td><td>{row.targetType}{row.targetId && <small>{row.targetId}</small>}</td><td>{row.actor?.email ?? 'System'}</td><td>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(row.createdAt))}</td></tr>)}</tbody></table></div>}
      {nextCursor && <div className="report-pagination"><span>{rows.length} activity records loaded</span><button className="button-secondary" disabled={loading} onClick={() => void load(nextCursor, true)}>Load more</button></div>}
    </section>
  </>;
}

function AdminMfaSettings() {
  const [status, setStatus] = useState<AdminMfaStatus | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpAuthUri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [resetMode, setResetMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function refresh() { setStatus(await getAdminMfaStatus()); }
  useEffect(() => { refresh().catch((cause) => setError(cause instanceof Error ? cause.message : 'MFA status could not be loaded.')); }, []);
  async function startSetup() {
    setBusy(true); setError(''); setNotice(''); setCodes(null);
    try { setSetup(await beginAdminMfaSetup()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Authenticator setup could not start.'); }
    finally { setBusy(false); }
  }
  async function confirmSetup(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try { const result = await enableAdminMfa({ currentPassword: password, code }); setCodes(result.recoveryCodes); setSetup(null); setPassword(''); setCode(''); await refresh(); setNotice('Multi-factor sign-in is enabled. Save your recovery codes now.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Authenticator could not be enabled.'); }
    finally { setBusy(false); }
  }
  async function replaceCodes(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try { const result = await replaceAdminMfaRecoveryCodes({ currentPassword: password, code }); setCodes(result.recoveryCodes); setPassword(''); setCode(''); await refresh(); setNotice('Previous recovery codes were invalidated. Save the new codes now.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Recovery codes could not be replaced.'); }
    finally { setBusy(false); }
  }
  async function resetAuthenticator(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice(''); setCodes(null);
    try { const result = await resetAdminMfaAuthenticator({ currentPassword: password, recoveryCode }); setSetup(result); setPassword(''); setRecoveryCode(''); setResetMode(false); await refresh(); setNotice('Authenticator reset. Add the new key and confirm a code to re-enable MFA.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Authenticator could not be reset.'); }
    finally { setBusy(false); }
  }
  async function copyCodes() { if (!codes) return; try { await navigator.clipboard.writeText(codes.join('\n')); setNotice('Recovery codes copied. Store them somewhere private.'); } catch { setError('Could not copy codes. Select and copy them manually.'); } }
  return <section className="content-section settings-mfa-card"><div className="settings-mfa-heading"><div><p className="date-label">ADMIN SIGN-IN</p><h2>Multi-factor authentication</h2><p>Use an authenticator app for a one-time code in addition to your password.</p></div>{status && <span className={`report-status ${status.enabled ? 'report-status-active' : 'report-status-inactive'}`}>{status.enabled ? 'Enabled' : 'Not enabled'}</span>}</div>
    {error && <p className="inline-error" role="alert">{error}</p>}{notice && <p className="assessment-message" role="status">{notice}</p>}
    {!status ? <p className="report-empty">Loading MFA status…</p> : status.enabled ? <><p className="settings-mfa-copy">MFA is enabled. {status.recoveryCodesRemaining} unused recovery codes remain. Each code can be used once if your authenticator is unavailable.</p><form className="settings-mfa-form" onSubmit={(event) => void replaceCodes(event)}><label>Current password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128}/></label><label>Authenticator code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} required pattern="[0-9]{6}" maxLength={6}/></label><button className="button-secondary" disabled={busy}>{busy ? 'Replacing…' : 'Replace recovery codes'}</button></form><button className="button-link settings-mfa-reset-link" type="button" onClick={() => { setResetMode((active) => !active); setError(''); }}>Lost access to authenticator?</button>{resetMode && <form className="settings-mfa-form" onSubmit={(event) => void resetAuthenticator(event)}><label>Current password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128}/></label><label>Unused recovery code<input value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} required maxLength={32}/></label><button className="button-danger" disabled={busy}>{busy ? 'Resetting…' : 'Reset authenticator'}</button><small>Reset uses one recovery code and requires setting up MFA again in this session.</small></form>}</> : setup ? <><div className="settings-mfa-setup"><p>In your authenticator app, add an account using this key. Keep it private.</p><code>{setup.secret}</code><a href={setup.otpAuthUri}>Open in an authenticator app</a><small>Once added, enter the current code and your password to confirm setup.</small></div><form className="settings-mfa-form" onSubmit={(event) => void confirmSetup(event)}><label>Current password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128}/></label><label>Authenticator code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} required pattern="[0-9]{6}" maxLength={6}/></label><button className="button-primary" disabled={busy}>{busy ? 'Enabling…' : 'Confirm and enable MFA'}</button></form></> : <><p className="settings-mfa-copy">Add a time-based authenticator before deploying to production. Recovery codes are shown once after setup.</p><button className="button-primary" disabled={busy} onClick={() => void startSetup()}>{busy ? 'Preparing…' : 'Set up authenticator'}</button></>}
    {codes && <div className="settings-recovery-codes"><div><strong>Save these recovery codes</strong><button type="button" className="button-secondary" onClick={() => void copyCodes()}>Copy codes</button></div><p>Each code works once. Store them in a password manager or another private place. They will not be shown again.</p><code>{codes.join('\n')}</code></div>}
  </section>;
}

function SectionPage({ page, onAddStudent }: { page: PageId; onAddStudent: () => void }) {
  const item = navItems.find((nav) => nav.id === page)!;
  const Icon = item.icon;
  const action = page === 'students' ? <button className="button-primary" onClick={onAddStudent}><Plus size={17}/>Add student</button> : null;
  return <>
    <div className="page-heading section-page-heading"><div><p className="date-label">ADMINISTRATION</p><h1>{item.label}</h1><p className="page-description">{descriptions[page]}</p></div>{action}</div>
    <section className="content-section section-empty-state"><div className="large-empty-icon"><Icon size={23}/></div><h2>{page === 'students' ? 'Student records will appear here' : `${item.label} setup is next`}</h2><p>{page === 'students' ? 'Connect the database and secure account creation before adding real student records.' : 'This page will be built after the foundation, access rules and database are reviewed.'}</p><div className="empty-state-note"><ShieldCheck size={16}/><span>No sample records are shown as real institute data.</span></div></section>
  </>;
}
