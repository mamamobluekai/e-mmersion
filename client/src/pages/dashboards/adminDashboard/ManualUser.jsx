import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  School,
  ShieldCheck,
  Plus,
  AlertCircle,
} from 'lucide-react';
import { createUser } from '../../../api/adminApi';
import { useToast } from '../../../components/admin/toastContext';
import styles from './ManualUser.module.css';

const ROLES = [
  {
    key: 'teacher',
    label: 'Teacher',
    icon: School,
    description:
      'Add teaching staff manually. Each account is created with the department and designation you provide.',
  },
  {
    key: 'coordinator',
    label: 'Coordinator',
    icon: ShieldCheck,
    description:
      'Add a work immersion coordinator and email them a temporary password.',
  },
];

function manualFields(role) {
  const teacher = role === 'teacher';
  return [
    { key: 'firstName', label: 'First Name', placeholder: 'Maria Isabel', maxLength: 100 },
    { key: 'lastName', label: 'Last Name', placeholder: 'De la Cruz', maxLength: 100 },
    { key: 'email', label: 'Email', type: 'email', placeholder: 'maria.delacruz@example.edu.ph', maxLength: 255,
      pattern: String.raw`[^\s@]+@[^\s@]+\.[^\s@]+` },
    { key: 'employeeId', label: teacher ? 'Employee ID' : 'Coordinator ID',
      placeholder: teacher ? 'T-2026-001' : 'C-2026-001', maxLength: 100 },
    { key: 'department', label: 'Department', placeholder: 'Senior High School', maxLength: 255 },
    { key: 'position', label: 'Position', placeholder: teacher ? 'Teacher II' : 'Work Immersion Coordinator', maxLength: 255 },
    { key: 'phone', label: 'Phone Number', type: 'tel', placeholder: '09171234567',
      pattern: '09[0-9]{9}', inputMode: 'numeric', maxLength: 11 },
  ];
}

const EMPTY_FORM = {
  firstName: '',
  lastName: '',
  email: '',
  employeeId: '',
  department: '',
  position: '',
  phone: '',
};

export default function ManualUser() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [selectedRole, setSelectedRole] = useState('teacher');
  const [formData, setFormData] = useState({ ...EMPTY_FORM });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const roleConfig = ROLES.find((r) => r.key === selectedRole);

  const fields = manualFields(selectedRole);

  const handleRoleChange = (key) => {
    setSelectedRole(key);
    setFormData({ ...EMPTY_FORM });
    setError('');
  };

  const handleInputChange = (key, value) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
    setError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const blank = fields.find(({ key }) => !formData[key].trim());
    if (blank) {
      setError(`${blank.label} is required.`);
      e.currentTarget.elements[blank.key].focus();
      return;
    }
    setLoading(true);

    try {
      const payload = {
        firstName: formData.firstName.trim(),
        lastName: formData.lastName.trim(),
        email: formData.email.trim(),
        role: selectedRole,
        employeeId: formData.employeeId ? formData.employeeId.trim() : undefined,
        department: formData.department ? formData.department.trim() : undefined,
        position: formData.position ? formData.position.trim() : undefined,
        phone: formData.phone.trim(),
      };

      const result = await createUser(payload);
      showToast(result.message, result.emailSent ? 'success' : 'warning');
      navigate('/dashboard/admin/upload-users', {
        state: result.emailSent ? undefined : { resendEmail: result.user.email, emailError: result.emailError },
      });
    } catch (err) {
      setError(err.message || 'Failed to create account. Please try again.');
      showToast(err.message || 'Failed to create account.', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div className={styles.headerCopy}>
          <p className={styles.eyebrow}>Create User Account</p>
          <h1>Manually Add User</h1>
          <p>
            Create a teacher or coordinator account one at a time.
            We email the user a temporary password. They use it to sign in and choose their own password.
          </p>
        </div>
        <button
          type="button"
          className={styles.backBtn}
          onClick={() => navigate('/dashboard/admin/upload-users')}
          aria-label="Back to Add Users"
        >
          <ArrowLeft size={16} strokeWidth={1.9} aria-hidden="true" />
          Back
        </button>
      </div>

      <section className={styles.roleSelectorCard}>
        <div className={styles.roleSelectorHeader}>
          <h2>Choose Role</h2>
          <p>Select the type of account you want to create manually.</p>
        </div>
        <div className={styles.roleGrid}>
          {ROLES.map((role) => {
            const RoleIcon = role.icon;
            const isActive = selectedRole === role.key;
            return (
              <button
                key={role.key}
                type="button"
                className={`${styles.roleButton} ${isActive ? styles.roleButtonActive : ''}`}
                onClick={() => handleRoleChange(role.key)}
                disabled={loading}
                aria-pressed={isActive}
              >
                <span className={styles.roleIcon}>
                  <RoleIcon size={18} aria-hidden="true" />
                </span>
                <span className={styles.roleName}>{role.label}</span>
                <span className={styles.roleDesc}>{role.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className={styles.createFormCard}>
        <div className={styles.createFormHeader}>
          <h2>Create {roleConfig.label} Account</h2>
        </div>

        {error && (
          <div className={styles.errorAlert} role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            {error}
          </div>
        )}

        <form className={styles.createFormBody} onSubmit={handleSubmit}>
          <div className={styles.formGrid}>
            {fields.map((field) => (
              <div
                key={field.key}
                className={`${styles.field} ${styles.fieldFull}`}
              >
                <label htmlFor={field.key}>
                  {field.label} *
                </label>
                <input
                  id={field.key}
                  name={field.key}
                  type={field.type || 'text'}
                  placeholder={field.placeholder}
                  maxLength={field.maxLength}
                  pattern={field.pattern}
                  inputMode={field.inputMode}
                  value={formData[field.key] || ''}
                  onChange={(e) => handleInputChange(field.key, e.target.value)}
                  required
                  autoComplete="off"
                  disabled={loading}
                />
              </div>
            ))}
          </div>

          <div className={styles.formActions}>
            <button
              type="button"
              className={styles.cancelBtn}
              onClick={() => {
                setFormData({ ...EMPTY_FORM });
                setError('');
              }}
              disabled={loading}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={styles.createBtn}
              disabled={loading}
            >
              <Plus size={16} aria-hidden="true" />
              {loading ? 'Creating...' : `Create ${roleConfig.label} Account`}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
