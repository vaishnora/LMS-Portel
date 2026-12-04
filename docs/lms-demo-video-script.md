# Vaishnora LMS video plan

These scripts are for a guided screen recording of the real portal. Use a demo database and fictional student details. Never show live student contact details, credentials, payment secrets, webhook settings or real payment links on camera.

## Audience introduction · 60 seconds

**Opening (0–7s)**  
On screen: Public course enrollment page with course, duration and the calculated total; show the separate Admin / Student sign-in link.  
Voiceover: “Meet Vaishnora LMS: students can choose a course and access period, while institute and student portals stay protected behind sign-in.”

**One workspace (7–17s)**  
On screen: Admin dashboard summary and navigation.  
Voiceover: “Administrators can manage student accounts, organize courses, track payments and follow learning progress from a focused dashboard.”

**Structured learning (17–28s)**  
On screen: Course catalog, module, lesson, video, thumbnail and notes indicators.  
Voiceover: “Courses are organized into modules and lessons, with video, thumbnails and notes ready for students.”

**Payment to access (28–40s)**  
On screen: Enter fictional student details, choose a course and duration, show the automatic total, complete a Razorpay test checkout and return after webhook confirmation.  
Voiceover: “The course price is calculated from its monthly fee and the selected access period. Verified payment activates enrollment.”

**Student experience (40–51s)**  
On screen: Student portal, course lesson, progress and assessment.  
Voiceover: “Students sign in to their own learning space, continue lessons, complete assessments and follow their progress.”

**Security and close (51–60s)**  
On screen: MFA/security settings, then Vaishnora LMS title.  
Voiceover: “Role-based access and account protections help keep institute records private. Vaishnora LMS—learning, organized.”

## Client walkthrough · 5–7 minutes

### 1. Public enrollment and access control

- Open the public enrollment page in a private browser window.
- Enter fictional student details; choose a published course and access duration; show the monthly fee × duration total.
- Point out that admin/student portals and private records require sign-in. Open the sign-in page from the top link if useful.

### 2. Admin sign-in and dashboard

- Sign in as the demo administrator. If MFA is enabled, complete the demo authenticator step.
- Show dashboard summary, quick actions, recent activity and responsive navigation.
- Open profile, show account/security controls, then close it.

### 3. Student account management

- Search the student directory by name/email; show the no-results state with a made-up query.
- Create a fictional student account and show where the admin shares the sign-in details.
- Open Manage; demonstrate profile update, password reset and account activate/suspend controls.
- Explain that course access is created only by confirmed payment.

### 4. Course authoring

- Create a draft course and open its outline.
- Add, rename, reorder and remove a module; add, edit, reorder and remove a lesson.
- Upload a demo video, thumbnail and PDF/notes; show the compact uploaded indicators and replace controls.
- Publish the lesson and course; show archive/restore controls if included in the release being demonstrated.

### 5. Razorpay payment and enrollment

- Set a monthly fee on the published course as Admin; the student-facing total is calculated on the server as monthly fee × selected duration.
- In a separate private browser, enter fictional student details on the public enrollment page and continue to Razorpay test checkout.
- Complete the test payment and return to the LMS. Wait for the signed webhook confirmation before showing success.
- Show the payment and automatic student/course enrollment in Admin → Payments and Students.
- Open Students → Manage and set the sign-in password. Return to the payment success screen and show the email prefilled on login. Never show a real secret or real payment link.

### 6. Student learning portal

- Sign in as the fictional student in a separate browser profile.
- Show assigned course and access period, open a lesson, play the demo video and open notes.
- Mark a lesson complete and show progress update.
- Open Assessments, take a short demo assessment and show the result/retake request flow if enabled.

### 7. Reports, notifications and security

- Return to Admin; show learning, payment and assessment reports using demo records.
- Open a notification and mark it read.
- Show MFA/security settings without revealing the QR seed, recovery codes, passwords or secrets.
- Sign out and show the confirmation prompt.

## Recording checklist

- Use a clean demo dataset, a separate browser profile and Razorpay test keys.
- Use 1920×1080 or 1280×720, hide browser bookmarks and unrelated desktop windows, and keep pointer movement deliberate.
- Keep narration paced; pause briefly after each important status change.
- Add subtitles for the narration, a short title card, and a final contact/next-step card before publishing.
- For a real client walkthrough, capture the running application screen. The sign-in quick view is an illustrative guest view; all protected data remains behind login.
