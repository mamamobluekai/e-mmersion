import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import {
  getStudentName,
  getStudentInitials,
  getStudentContact,
  getStudentStrand,
} from './studentFields';
import styles from './StudentDetailModal.module.css';

const emptyValue = 'Not provided';

function formatValue(value) {
  if (value === null || value === undefined || value === '') return emptyValue;
  return value;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  return date.toLocaleDateString(undefined, dateOnly ? { timeZone: 'UTC' } : undefined);
}

function DetailItem({ label, value }) {
  return (
    <div className={styles.detailItem}>
      <span>{label}</span>
      <strong>{formatValue(value)}</strong>
    </div>
  );
}

function DetailSection({ title, children }) {
  return (
    <section className={styles.detailSection}>
      <h3>{title}</h3>
      <div className={styles.detailGrid}>{children}</div>
    </section>
  );
}

function StudentDetailModal({ student, batch, placement, onClose, children, pendingContent, variant = 'centered' }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const hasStudent = Boolean(student);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = prevOverflow;
    };
  }, [hasStudent]);

  if (!student) return null;

  const name = getStudentName(student) || 'Student';
  const coordinatorName = placement
    ? placement.coordinator_name
    : [batch?.coordinator_first_name, batch?.coordinator_last_name].filter(Boolean).join(' ').trim();
  const batchLabel = placement?.batch_number ? `BATCH - ${placement.batch_number}` : placement?.batch_label || batch?.batch_label;
  const preferredPartner = placement && student.preferred_partner_name;

  const isDrawer = variant === 'drawer';
  const panelClass = isDrawer ? `${styles.modal} ${styles.modalDrawer}` : styles.modal;
  function close() {
    dialogRef.current.close();
    onClose();
  }

  return (
    <dialog
      className={panelClass}
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className={styles.header}>
        <div className={styles.identityBlock}>
          {student.photo_url ? (
            <img className={styles.avatar} src={student.photo_url} alt="" />
          ) : (
            <div className={styles.avatarFallback}>{getStudentInitials(student)}</div>
          )}
          <div>
            <span className={styles.eyebrow}>STUDENT INFORMATION</span>
            <h2 id={titleId}>{name}</h2>
            <p>
              {student.student_number || 'No student number'}
              {student.grade_level ? ` · Grade ${String(student.grade_level).replace(/^Grade\s+/i, '')}` : ''}
            </p>
          </div>
        </div>
        <button type="button" className={styles.closeButton} onClick={close} aria-label="Close student information">
          <X size={19} aria-hidden="true" />
        </button>
      </div>

      <div className={styles.body}>
        {pendingContent ?? <>
          <DetailSection title="Academic">
            <DetailItem label="Student Number" value={student.student_number} />
            <DetailItem label="Account Status" value={student.account_status || student.status} />
            <DetailItem label="Grade Level" value={student.grade_level} />
            <DetailItem label="Section" value={student.section} />
            <DetailItem label="Track / Strand" value={getStudentStrand(student)} />
            <DetailItem label="School" value={student.school} />
            <DetailItem label="Academic Notes" value={student.academic_notes} />
          </DetailSection>

          <DetailSection title="Personal">
            <DetailItem label="Gender" value={student.gender} />
            <DetailItem label="Birthdate" value={formatDate(student.birthdate)} />
            <DetailItem label="Age" value={student.age} />
            <DetailItem label="Email" value={student.email} />
            <DetailItem label="Contact Number" value={getStudentContact(student)} />
            <DetailItem label="Home Address" value={student.home_address} />
          </DetailSection>

          <DetailSection title="Immersion">
            <DetailItem label="Batch" value={batchLabel} />
            <DetailItem label="Coordinator" value={coordinatorName} />
            {placement && (
              <>
                <DetailItem label="Assigned Partner Institution" value={placement.partner_institution_name} />
                <DetailItem label="Workplace Supervisor" value={placement.supervisor_name} />
                {placement.deployment_start && <DetailItem label="Deployment Start" value={formatDate(placement.deployment_start)} />}
                {placement.student_start && placement.student_start !== placement.deployment_start && (
                  <DetailItem label="Student Placement Start" value={formatDate(placement.student_start)} />
                )}
                {placement.deployment_end && <DetailItem label="Deployment End" value={formatDate(placement.deployment_end)} />}
              </>
            )}
            <DetailItem label="Preferred Industry" value={student.preferred_industry} />
            <DetailItem
              label={preferredPartner ? 'Preferred Partner Institution' : 'Preferred Company'}
              value={preferredPartner || student.preferred_company}
            />
            <DetailItem label="Career Goal" value={student.career_goal} />
            <DetailItem label="Industry Reason" value={student.industry_reason} />
          </DetailSection>

          <DetailSection title="Guardian / Emergency">
            <DetailItem label="Guardian Name" value={student.guardian_name} />
            <DetailItem label="Guardian Relationship" value={student.guardian_relationship} />
            <DetailItem label="Guardian Contact" value={student.guardian_contact} />
            <DetailItem label="Guardian Email" value={student.guardian_email} />
            <DetailItem label="Guardian Address" value={student.guardian_address} />
            <DetailItem label="Emergency Contact" value={student.emergency_contact} />
            <DetailItem
              label="Emergency Number"
              value={student.emergency_contact_number}
            />
          </DetailSection>

          {children}
        </>}
        </div>
    </dialog>
  );
}

export default StudentDetailModal;
