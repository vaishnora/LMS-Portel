export type AuthUser = {
  id: string;
  email: string;
  role: 'ADMIN' | 'STUDENT';
  status: 'ACTIVE' | 'DISABLED';
  mustChangePassword: boolean;
  studentProfile?: { fullName: string; phone: string | null } | null;
};

export type AuthSession = {
  user: AuthUser;
  accountLocked: boolean;
  lockReason: string | null;
  causeAssignmentId: string | null;
};

export type StudentProgress = { lessonId: string; completedAt: string | null; lastAccessedAt: string };
export type StudentLearningLesson = { id: string; title: string; contentText: string | null; position: number; materials: CourseMaterial[] };
export type StudentLearningModule = { id: string; title: string; position: number; lessons: StudentLearningLesson[] };
export type StudentLearningCourse = { assignmentId: string; startDate: string; expiresAt: string; durationDays: number; durationMonths: number | null; course: { id: string; title: string; description: string | null; modules: StudentLearningModule[] }; progress: StudentProgress[] };

export async function getStudentCourses(): Promise<StudentLearningCourse[]> {
  const result = await request<{ courses: StudentLearningCourse[] }>('/student/courses');
  return result.courses;
}

export async function setStudentLessonProgress(assignmentId: string, lessonId: string, completed: boolean): Promise<StudentProgress> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ progress: StudentProgress }>(`/student/assignments/${encodeURIComponent(assignmentId)}/lessons/${encodeURIComponent(lessonId)}/progress`, { method: 'PUT', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ completed }) });
  return result.progress;
}

type ApiEnvelope<T> = { data: T } | { error: { code: string; message: string } };

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (typeof options.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api/v1${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok) {
    const error = payload && 'error' in payload ? payload.error : undefined;
    throw new ApiError(error?.message ?? 'The request could not be completed.', response.status, error?.code);
  }
  if (!payload || !('data' in payload)) throw new ApiError('The server returned an unexpected response.', response.status);
  return payload.data;
}

function readCsrfCookie(): string | undefined {
  const entry = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('vaishnora_csrf='));
  if (!entry) return undefined;
  try { return decodeURIComponent(entry.slice('vaishnora_csrf='.length)); }
  catch { return undefined; }
}

export async function getAuthSession(): Promise<AuthSession> {
  return request<AuthSession>('/auth/me');
}

export async function signIn(identifier: string, password: string): Promise<{ challengeToken?: string }> {
  const result = await request<{ user?: AuthUser; csrfToken?: string; mfaRequired?: boolean; challengeToken?: string }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  return result.mfaRequired && result.challengeToken ? { challengeToken: result.challengeToken } : {};
}

export async function verifyAdminMfaLogin(challengeToken: string, code: string): Promise<void> {
  await request<{ user: AuthUser; csrfToken: string }>('/auth/login/mfa', { method: 'POST', body: JSON.stringify({ challengeToken, code }) });
}

export async function updateMyStudentProfile(input: { fullName: string; phone: string | null }): Promise<{ fullName: string; phone: string | null }> {
  return (await request<{ profile: { fullName: string; phone: string | null } }>('/auth/student/profile', { method: 'PUT', headers: csrfHeaders(), body: JSON.stringify(input) })).profile;
}

export type AiTutorMode = 'ask' | 'summary' | 'practice';
export type AiTutorAnswer = { answer: string; mode: AiTutorMode; sources: Array<{ lessonId: string; lessonTitle: string; moduleTitle: string }> };
export async function askAiTutor(input: { assignmentId: string; lessonId?: string; question: string; mode: AiTutorMode }): Promise<AiTutorAnswer> {
  return request('/student/ai-tutor/ask', { method: 'POST', body: JSON.stringify(input) });
}
export async function getAiTutorStatus(): Promise<{ available: boolean }> { return request('/student/ai-tutor/status'); }

function csrfHeaders(): HeadersInit {
  const csrfToken = readCsrfCookie();
  return csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
}

export type AdminMfaStatus = { enabled: boolean; enrollmentPending: boolean; recoveryCodesRemaining: number };
export async function getAdminMfaStatus(): Promise<AdminMfaStatus> { return request('/auth/admin/mfa/status'); }
export async function beginAdminMfaSetup(): Promise<{ secret: string; otpAuthUri: string }> {
  return request('/auth/admin/mfa/setup', { method: 'POST', headers: csrfHeaders(), body: JSON.stringify({}) });
}
export async function enableAdminMfa(input: { currentPassword: string; code: string }): Promise<{ recoveryCodes: string[] }> {
  return request('/auth/admin/mfa/enable', { method: 'POST', headers: csrfHeaders(), body: JSON.stringify(input) });
}
export async function replaceAdminMfaRecoveryCodes(input: { currentPassword: string; code: string }): Promise<{ recoveryCodes: string[] }> {
  return request('/auth/admin/mfa/recovery-codes', { method: 'POST', headers: csrfHeaders(), body: JSON.stringify(input) });
}
export async function resetAdminMfaAuthenticator(input: { currentPassword: string; recoveryCode: string }): Promise<{ secret: string; otpAuthUri: string }> {
  return request('/auth/admin/mfa/reset-authenticator', { method: 'POST', headers: csrfHeaders(), body: JSON.stringify(input) });
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request<{ user: AuthUser; csrfToken: string }>('/auth/change-password', {
    method: 'POST',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export async function signOut(): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request<void>('/auth/logout', {
    method: 'POST',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
  });
}

export type StudentRecord = {
  id: string;
  email: string;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
  studentProfile: { fullName: string; phone: string | null } | null;
};

export type StudentPage = { students: StudentRecord[]; total: number; nextCursor: string | null };
export type CreatedStudent = { student: StudentRecord; temporaryPassword: string };

export async function listStudents(options: { q?: string; cursor?: string } = {}): Promise<StudentPage> {
  const query = new URLSearchParams();
  if (options.q) query.set('q', options.q);
  if (options.cursor) query.set('cursor', options.cursor);
  const suffix = query.size ? `?${query.toString()}` : '';
  return request<StudentPage>(`/admin/students${suffix}`);
}

export async function createStudent(input: { fullName: string; email: string; phone?: string; temporaryPassword: string }): Promise<CreatedStudent> {
  const csrfToken = readCsrfCookie();
  return request<CreatedStudent>('/admin/students', {
    method: 'POST',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    body: JSON.stringify(input),
  });
}

export async function updateStudent(studentId: string, input: { fullName: string; email: string; phone: string | null }): Promise<StudentRecord> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ student: StudentRecord }>(`/admin/students/${encodeURIComponent(studentId)}`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
  return result.student;
}

export async function setStudentStatus(studentId: string, status: StudentRecord['status']): Promise<StudentRecord> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ student: StudentRecord }>(`/admin/students/${encodeURIComponent(studentId)}/status`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ status }) });
  return result.student;
}

export async function resetStudentCredentials(studentId: string, password: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request<void>(`/admin/students/${encodeURIComponent(studentId)}/credentials`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ password }) });
}

export type CourseRecord = {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  certificateEnabled: boolean;
  monthlyFeeMinor: string | null;
  currency: string;
  createdAt: string;
  _count: { modules: number; assignments: number };
  certificateTemplate?: { id: string; originalName: string; mimeType: string; sizeBytes: string; updatedAt: string } | null;
};

export type CoursePage = { courses: CourseRecord[]; total: number; nextCursor: string | null };
export type PublicCourse = { id: string; title: string; description: string | null; monthlyFeeMinor: string | null; currency: string };
export async function listPublicCourses(): Promise<PublicCourse[]> { return (await request<{ courses: PublicCourse[] }>('/public/enrollments/courses')).courses; }

export async function listCourses(options: { q?: string; cursor?: string; status?: CourseRecord['status'] } = {}): Promise<CoursePage> {
  const query = new URLSearchParams();
  if (options.q) query.set('q', options.q);
  if (options.cursor) query.set('cursor', options.cursor);
  if (options.status) query.set('status', options.status);
  const suffix = query.size ? `?${query.toString()}` : '';
  return request<CoursePage>(`/admin/courses${suffix}`);
}

export async function createCourse(input: { title: string; description?: string; monthlyFeeRupees: number; certificateEnabled?: boolean }): Promise<CourseRecord> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ course: CourseRecord }>('/admin/courses', {
    method: 'POST',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    body: JSON.stringify(input),
  });
  return result.course;
}

export type CourseMaterial = { id: string; title: string; originalName: string; mimeType: string; createdAt: string };
export type CourseLesson = { id: string; title: string; contentText: string | null; position: number; published: boolean; createdAt: string; materials: CourseMaterial[] };
export type CourseModule = { id: string; title: string; position: number; lessons: CourseLesson[] };
export type CourseDetail = CourseRecord & { modules: CourseModule[] };

export async function getCourse(courseId: string): Promise<CourseDetail> {
  const result = await request<{ course: CourseDetail }>(`/admin/courses/${encodeURIComponent(courseId)}`);
  return result.course;
}

export async function updateCourse(courseId: string, input: { title: string; description: string | null; monthlyFeeRupees: number; certificateEnabled: boolean }): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
}

export async function setCourseCertificateEnabled(courseId: string, enabled: boolean): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/certificate`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ enabled }) });
}

export async function deleteCourse(courseId: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}`, { method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} });
}

export async function createCourseModule(courseId: string, title: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/modules`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ title }) });
}

export async function updateCourseModule(courseId: string, moduleId: string, title: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ title }) });
}

export async function deleteCourseModule(courseId: string, moduleId: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}`, { method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} });
}

export async function moveCourseModule(courseId: string, moduleId: string, direction: 'UP' | 'DOWN'): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}/move`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ direction }) });
}

export async function moveCourseLesson(lessonId: string, direction: 'UP' | 'DOWN'): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/lessons/${encodeURIComponent(lessonId)}/move`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ direction }) });
}

export async function createCourseLesson(courseId: string, moduleId: string, input: { title: string; contentText: string }): Promise<{ id: string }> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ lesson: { id: string } }>(`/admin/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}/lessons`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
  return result.lesson;
}

export async function updateCourseLesson(lessonId: string, input: { title: string; contentText: string }): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/lessons/${encodeURIComponent(lessonId)}`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
}

export async function deleteCourseLesson(lessonId: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/lessons/${encodeURIComponent(lessonId)}`, { method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} });
}

export async function setCourseStatus(courseId: string, status: CourseRecord['status']): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/${encodeURIComponent(courseId)}/status`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ status }) });
}

export async function setCourseLessonPublished(lessonId: string, published: boolean): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/courses/lessons/${encodeURIComponent(lessonId)}/published`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ published }) });
}


export async function uploadCourseMaterial(courseId: string, moduleId: string, lessonId: string, file: File): Promise<CourseMaterial> {
  if (file.size > 250 * 1024 * 1024) throw new ApiError('Each course file must be 250 MB or smaller.', 413, 'FILE_TOO_LARGE');
  const csrfToken = readCsrfCookie();
  const headers = new Headers({
    'X-Original-File-Name': encodeURIComponent(file.name),
    'X-File-Mime': file.type || 'application/octet-stream',
    'Content-Type': file.type || 'application/octet-stream',
  });
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const result = await request<{ material: CourseMaterial }>(`/admin/courses/${encodeURIComponent(courseId)}/modules/${encodeURIComponent(moduleId)}/lessons/${encodeURIComponent(lessonId)}/materials`, { method: 'POST', headers, body: file });
  return result.material;
}


export type AssignmentRecord = {
  id: string;
  studentUserId: string;
  courseId: string;
  durationDays: number;
  durationMonths: number | null;
  startDate: string;
  expiresAt: string;
  accessStatus: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED' | 'RENEWED';
  agreedFeeMinor: string;
  currency: string;
  student: { email: string; fullName: string };
  course: { title: string };
};

export async function listAssignments(cursor?: string): Promise<{ assignments: AssignmentRecord[]; total: number; nextCursor: string | null }> {
  const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  return request(`/admin/assignments${suffix}`);
}

export async function createAssignment(input: { studentUserId: string; courseId: string; durationMonths: number; feeRupees?: number }): Promise<{ assignment: AssignmentRecord; expiresAt: string; durationMonths: number }> {
  const csrfToken = readCsrfCookie();
  return request<{ assignment: AssignmentRecord; expiresAt: string; durationMonths: number }>('/admin/assignments', { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
}

export type PaymentOrder = { id: string; fullName: string; email: string; phone: string | null; durationMonths: number; amountMinor: string; currency: string; status: 'OPEN' | 'PAID' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED'; paymentUrl: string | null; createdAt: string; expiresAt: string | null; paidAt: string | null; studentUserId: string | null; course: { id: string; title: string } };

export async function listPaymentOrders(): Promise<PaymentOrder[]> {
  const result = await request<{ orders: PaymentOrder[] }>('/admin/payments');
  return result.orders;
}

export async function getPaymentSummary(): Promise<{ total: number; pending: number; completed: number; paidNeedsReview: number; collectedMinor: string; approvedPayments: number }> {
  return request('/admin/payments/summary');
}

export type LearningReportRow = { id: string; studentUserId: string; studentName: string; email: string; studentStatus: 'ACTIVE' | 'DISABLED'; courseId: string; courseTitle: string; durationMonths: number | null; durationDays: number; startDate: string; expiresAt: string; accessStatus: string; isAccessActive: boolean; completedLessons: number; totalLessons: number; completionPercent: number };
export type LearningReportSummary = { students: number; activeStudents: number; activeAccess: number; expiringSoon: number };
export async function getLearningReportSummary(): Promise<LearningReportSummary> { return request('/admin/reports/summary'); }
export type AiTutorUsageRow = { day: string; model: string; mode: string; requestCount: number; inputTokens: number; outputTokens: number; totalTokens: number; unmeteredRequests: number; estimatedCostUsd: number | null };
export type AiTutorUsageReport = { days: number; costConfigured: boolean; inputPriceUsdPerMillion: number | null; outputPriceUsdPerMillion: number | null; totals: Omit<AiTutorUsageRow, 'day' | 'model' | 'mode'>; rows: AiTutorUsageRow[] };
export async function getAiTutorUsageReport(days = 30): Promise<AiTutorUsageReport> { return request(`/admin/reports/ai-usage?days=${days}`); }
export async function getLearningReport(query = '', cursor?: string): Promise<{ rows: LearningReportRow[]; total: number; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (cursor) params.set('cursor', cursor);
  return request(`/admin/reports${params.size ? `?${params}` : ''}`);
}
export type AdminActivityRecord = { id: string; action: string; targetType: string; targetId: string | null; createdAt: string; actor: { email: string } | null };
export async function getAdminActivity(cursor?: string): Promise<{ rows: AdminActivityRecord[]; nextCursor: string | null }> {
  const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  return request(`/admin/reports/activity${suffix}`);
}

export async function createPaymentOrder(input: { fullName: string; email: string; phone: string; courseId: string; durationMonths: number }): Promise<PaymentOrder> {
  const csrfToken = readCsrfCookie();
  const result = await request<{ order: PaymentOrder }>('/admin/payments', { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
  return result.order;
}

export type PublicEnrollmentResult = { orderId: string; paymentUrl: string; amountMinor: string; currency: string; durationMonths: number; courseTitle: string };
export async function createPublicEnrollment(input: { fullName: string; email: string; phone: string; courseId: string; durationMonths: number }): Promise<PublicEnrollmentResult> {
  return (await request<{ order: PublicEnrollmentResult }>('/public/enrollments', { method: 'POST', body: JSON.stringify(input) })).order;
}
export async function getPublicEnrollmentStatus(orderId: string): Promise<{ status: PaymentOrder['status']; paidAt: string | null }> {
  return request(`/public/enrollments/${encodeURIComponent(orderId)}/status`);
}

export type AssessmentRecord = { id: string; courseId: string; title: string; instructions: string | null; passPercent: number; durationMinutes: number | null; attemptLimit: number; status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; sebRequired: boolean; sebBrowserExamKeyCount: number; sebConfigOriginalName: string | null; course: { id: string; title: string }; questions: Array<{ id: string; prompt: string; options: string[]; correctOptionIndex: number; position: number }>; _count: { attempts: number } };
export async function listAssessments(): Promise<AssessmentRecord[]> { return (await request<{ assessments: AssessmentRecord[] }>('/admin/assessments')).assessments; }
export async function createAssessment(input: { courseId: string; title: string; instructions?: string; passPercent: number; attemptLimit: number; durationMinutes?: number | null }): Promise<AssessmentRecord> {
  const csrfToken = readCsrfCookie();
  return (await request<{ assessment: AssessmentRecord }>('/admin/assessments', { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) })).assessment;
}
export async function addAssessmentQuestion(assessmentId: string, input: { prompt: string; options: string[]; correctOptionIndex: number }): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/assessments/${encodeURIComponent(assessmentId)}/questions`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
}
export async function setAssessmentStatus(assessmentId: string, status: AssessmentRecord['status']): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/assessments/${encodeURIComponent(assessmentId)}/status`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ status }) });
}
export async function updateAssessmentSebSettings(assessmentId: string, input: { enabled: boolean; browserExamKeys: string[] }): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/assessments/${encodeURIComponent(assessmentId)}/seb`, { method: 'PUT', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify(input) });
}
export async function uploadAssessmentSebConfig(assessmentId: string, file: File): Promise<void> {
  const csrfToken = readCsrfCookie(); const headers = new Headers({ 'X-Original-File-Name': encodeURIComponent(file.name), 'X-File-Mime': file.type || 'application/octet-stream' }); if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  await request(`/admin/assessments/${encodeURIComponent(assessmentId)}/seb-config`, { method: 'POST', headers, body: file });
}
export async function deleteAssessmentSebConfig(assessmentId: string): Promise<void> { const csrfToken = readCsrfCookie(); await request(`/admin/assessments/${encodeURIComponent(assessmentId)}/seb-config`, { method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} }); }
export async function downloadStudentSebConfig(assessmentId: string, assignmentId: string): Promise<void> {
  const response = await fetch(`/api/v1/student/assessments/${encodeURIComponent(assessmentId)}/seb-config?assignmentId=${encodeURIComponent(assignmentId)}`, { credentials: 'include' });
  if (!response.ok) { let message = 'Safe Exam Browser configuration could not be downloaded.'; try { const data = await response.json(); message = data?.error?.message ?? message; } catch { /* keep fallback */ } throw new Error(message); }
  const blob = await response.blob(); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `${assessmentId}.seb`; link.click(); URL.revokeObjectURL(url);
}
export type AssessmentResultRecord = { id: string; submittedAt: string; startedAt: string; scorePercent: number | null; passed: boolean | null; timedOut: boolean; student: { email: string; studentProfile: { fullName: string } | null }; assessment: { id: string; title: string; passPercent: number; course: { title: string } } };
export async function listAssessmentResults(cursor?: string, assessmentId?: string): Promise<{ rows: AssessmentResultRecord[]; total: number; nextCursor: string | null }> {
  const params = new URLSearchParams(); if (cursor) params.set('cursor', cursor); if (assessmentId) params.set('assessmentId', assessmentId);
  return request(`/admin/assessments/results${params.size ? `?${params}` : ''}`);
}

export type CertificateRecord = { id: string; certificate: { id: string; certificateNumber: string; status: 'ISSUED' | 'REVOKED'; issuedAt: string; revokedAt: string | null } | null; student: { email: string; studentProfile: { fullName: string } | null }; course: { id: string; title: string }; lessonCount: number; completedLessons: number; assessmentsRequired: number; assessmentsPassed: boolean; eligible: boolean };
export async function listCertificates(cursor?: string): Promise<{ rows: CertificateRecord[]; total: number; nextCursor: string | null }> { const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''; return request(`/admin/certificates${suffix}`); }
export async function uploadCertificateTemplate(courseId: string, file: File): Promise<NonNullable<CourseRecord['certificateTemplate']>> {
  const csrfToken = readCsrfCookie();
  const headers = new Headers({ 'X-Original-File-Name': encodeURIComponent(file.name), 'X-File-Mime': file.type });
  if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const result = await request<{ template: NonNullable<CourseRecord['certificateTemplate']> }>(`/admin/certificates/courses/${encodeURIComponent(courseId)}/template`, { method: 'POST', headers, body: file });
  return result.template;
}
export async function deleteCertificateTemplate(courseId: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/certificates/courses/${encodeURIComponent(courseId)}/template`, { method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} });
}
export async function issueCertificate(assignmentId: string): Promise<{ id: string; certificateNumber: string; status: 'ISSUED'; issuedAt: string; student: { studentProfile: { fullName: string } | null }; course: { title: string } }> {
  const csrfToken = readCsrfCookie();
  return (await request<{ certificate: { id: string; certificateNumber: string; status: 'ISSUED'; issuedAt: string; student: { studentProfile: { fullName: string } | null }; course: { title: string } } }>(`/admin/certificates/assignments/${encodeURIComponent(assignmentId)}/issue`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} })).certificate;
}
export async function revokeCertificate(certificateId: string, reason: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/certificates/${encodeURIComponent(certificateId)}/revoke`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ reason }) });
}
export type StudentCertificate = { id: string; certificateNumber: string; status: 'ISSUED' | 'REVOKED'; issuedAt: string; revokedAt: string | null; revocationReason: string | null; course: { title: string } };
export type StudentCourseCertificate = { assignmentId: string; course: { id: string; title: string }; durationMonths: number | null; durationDays: number; lessonCount: number; completedLessons: number; assessmentsRequired: number; assessmentsPassed: boolean; eligible: boolean; templateAvailable: boolean; certificate: StudentCertificate | null };
export async function listStudentCertificates(): Promise<{ fullName: string; certificates: StudentCertificate[]; courseCertificates: StudentCourseCertificate[] }> { return request('/student/certificates'); }
export function studentCourseCertificateTemplateUrl(courseId: string): string { return `/api/v1/student/certificate-courses/${encodeURIComponent(courseId)}/template-file`; }
export async function getStudentCertificateTemplate(certificateId: string): Promise<Blob> {
  const response = await fetch(`/api/v1/student/certificates/${encodeURIComponent(certificateId)}/template-file`, { credentials: 'same-origin' });
  if (!response.ok) throw new ApiError('Certificate design could not be loaded.', response.status);
  return response.blob();
}

export type NotificationRecord = { id: string; kind: string; title: string; body: string; href: string | null; createdAt: string; readAt: string | null };
export async function listNotifications(): Promise<{ notifications: NotificationRecord[]; unreadCount: number; nextCursor: string | null }> { return request('/notifications'); }
export async function markNotificationRead(id: string): Promise<void> { const csrfToken = readCsrfCookie(); await request(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} }); }
export async function markAllNotificationsRead(): Promise<void> { const csrfToken = readCsrfCookie(); await request('/notifications/read-all', { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} }); }
export type AssessmentResult = { attemptId: string; scorePercent: number; passed: boolean; correct: number; total: number; timedOut: boolean };
export type StudentAssessmentAttempt = { attemptId: string; startedAt: string; deadlineAt: string | null; resuming: boolean; questions: Array<{ id: string; prompt: string; options: string[]; position: number }>; answers: Array<{ questionId: string; selectedOptionIndex: number }> };
export type RetakeRequestSummary = { id: string; failedAttemptId: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; requestedAt: string; reviewNote: string | null };
export type StudentAssessment = { id: string; title: string; instructions: string | null; passPercent: number; durationMinutes: number | null; attemptLimit: number; sebRequired: boolean; sebConfigAvailable: boolean; assignmentId: string; courseTitle: string; attemptsUsed: number; approvedRetakes: number; latestAttempt: { id: string; scorePercent: number | null; passed: boolean | null; submittedAt: string | null } | null; attemptHistory: Array<{ id: string; scorePercent: number | null; passed: boolean | null; submittedAt: string | null }>; latestRetakeRequest: RetakeRequestSummary | null; questions: Array<{ id: string; prompt: string; options: string[]; position: number }> };
export async function listStudentAssessments(): Promise<StudentAssessment[]> { return (await request<{ assessments: StudentAssessment[] }>('/student/assessments')).assessments; }
export async function startStudentAssessment(assessmentId: string, assignmentId: string): Promise<StudentAssessmentAttempt> {
  const csrfToken = readCsrfCookie();
  return request(`/student/assessments/${encodeURIComponent(assessmentId)}/start`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ assignmentId }) });
}
export async function saveStudentAssessmentAnswers(attemptId: string, answers: Array<{ questionId: string; selectedOptionIndex: number }>): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/student/attempts/${encodeURIComponent(attemptId)}/answers`, { method: 'PUT', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ answers }) });
}
export async function submitStudentAssessment(attemptId: string): Promise<AssessmentResult> {
  const csrfToken = readCsrfCookie();
  return request(`/student/attempts/${encodeURIComponent(attemptId)}/submit`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {} });
}
export async function requestStudentRetake(assessmentId: string, assignmentId: string, failedAttemptId: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/student/assessments/${encodeURIComponent(assessmentId)}/retake-requests`, { method: 'POST', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ assignmentId, failedAttemptId }) });
}

export type RetakeRequestRecord = { id: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; requestedAt: string; reviewedAt: string | null; reviewNote: string | null; student: { email: string; studentProfile: { fullName: string } | null }; assessment: { title: string; course: { title: string } }; failedAttempt: { scorePercent: number | null; submittedAt: string | null } };
export async function listRetakeRequests(status?: RetakeRequestRecord['status']): Promise<RetakeRequestRecord[]> { const suffix = status ? `?status=${status}` : ''; return (await request<{ requests: RetakeRequestRecord[] }>(`/admin/retake-requests${suffix}`)).requests; }
export async function decideRetakeRequest(id: string, status: 'APPROVED' | 'REJECTED', reviewNote?: string): Promise<void> {
  const csrfToken = readCsrfCookie();
  await request(`/admin/retake-requests/${encodeURIComponent(id)}`, { method: 'PATCH', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {}, body: JSON.stringify({ status, reviewNote }) });
}
