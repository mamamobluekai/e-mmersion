import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ImagePlus,
  User,
  Mail,
  Phone,
  Lock,
  ShieldCheck,
  Building2,
  Edit,
  Save,
  KeyRound,
  ChevronRight,
  X,
  Settings,
} from 'lucide-react';

import {
  getAdminProfile,
  updateAdminProfile,
  changeAdminPassword,
  uploadAdminProfilePicture,
} from '../../../api/adminApi';

import { useToast } from '../../../components/admin/toastContext';
import ProfileCameraDialog from '../../../components/common/ProfileCameraDialog';
import { useAuth } from '../../../context/AuthContext';
import { useTheme } from '../../../context/themeContextValue';
import { getPasswordFormProblem, MIN_PASSWORD_LENGTH, PASSWORD_REQUIREMENTS_TEXT } from '../../../utils/passwordPolicy';
import AccountDevices from '../AccountDevices';
import styles from './AdminProfileSettings.module.css';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_FIELDS = {
  admin: [{ name: 'department', label: 'Department', icon: Building2 }],
};

const roleLabels = {
  admin: 'Administrator',
};

export default function AdminProfileSettings({ section }) {
  const { showToast } = useToast();
  const { user, updateUser } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [pictureUploading, setPictureUploading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [activeSection, setActiveSection] = useState(section || 'profile');
  const [skipSplashScreen, setSkipSplashScreen] = useState(true);

  const [form, setForm] = useState({
    first_name: '',
    last_name: '',
    email: '',
    phone: '',
  });

  const [originalForm, setOriginalForm] = useState({
    first_name: '',
    last_name: '',
    email: '',
    phone: '',
  });

  const [pwdForm, setPwdForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  const fileInputRef = useRef(null);

  useEffect(() => {
    if (!window.visualViewport) return undefined;
    const viewport = window.visualViewport;
    const handleResize = () => {
      if (viewport.height < window.innerHeight * 0.85) {
        const active = document.activeElement;
        if (active && typeof active.scrollIntoView === 'function') {
          active.scrollIntoView({ block: 'center' });
        }
      }
    };
    viewport.addEventListener('resize', handleResize);
    return () => viewport.removeEventListener('resize', handleResize);
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);

    try {
      const data = await getAdminProfile();

      setProfile(data.user);

      const initialForm = {
        first_name: data.user.first_name || '',
        last_name: data.user.last_name || '',
        email: data.user.email || '',
        phone: data.user.phone || '',
      };

      setForm(initialForm);
      setOriginalForm(initialForm);
      setSkipSplashScreen(data.user.skip_splash_screen !== false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const handleFieldChange = (e) => {
    const { name, value } = e.target;

    setForm((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handlePwdChange = (e) => {
    const { name, value } = e.target;

    setPwdForm((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleRoleFieldChange = (name, value) => {
    setProfile((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleEdit = () => {
    setEditing(true);
  };

  const handleCancelEdit = () => {
    setForm(originalForm);
    setEditing(false);
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();

    const trimmedEmail = (form.email || '').trim();

    if (trimmedEmail !== (originalForm.email || '').trim()) {
      if (!EMAIL_PATTERN.test(trimmedEmail)) {
        showToast('Please enter a valid email address.', 'error');
        return;
      }

      if (trimmedEmail !== trimmedEmail.toLowerCase()) {
        showToast('Email must be in lowercase.', 'error');
        return;
      }
    }

    setSaving(true);

    try {
      const payload = { ...form, email: trimmedEmail };

      const roleFields = ROLE_FIELDS[user?.role] || [];

      for (const field of roleFields) {
        if (
          profile &&
          Object.prototype.hasOwnProperty.call(profile, field.name)
        ) {
          payload[field.name] = profile[field.name] || '';
        }
      }

      const data = await updateAdminProfile(payload);

      setProfile(data.user);
      setOriginalForm(form);

      updateUser({ ...data.user });

      showToast('Profile updated successfully.', 'success');
      setEditing(false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();

    const problem = getPasswordFormProblem(pwdForm.newPassword, pwdForm.confirmPassword);
    if (problem) {
      showToast(problem, 'error');
      return;
    }

    setPasswordSaving(true);

    try {
      await changeAdminPassword(
        pwdForm.currentPassword,
        pwdForm.newPassword,
        pwdForm.confirmPassword
      );

      showToast('Password changed successfully.', 'success');

      setPwdForm({
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
      });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setPasswordSaving(false);
    }
  };

  const uploadPicture = async (file) => {
    if (!file || pictureUploading) return;

    if (!file.type.startsWith('image/')) {
      showToast('Please upload an image file.', 'error');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      showToast('Image must be smaller than 5 MB.', 'error');
      return;
    }

    setPictureUploading(true);

    try {
      const data = await uploadAdminProfilePicture(file);

      setProfile((prev) => ({
        ...prev,
        photo_url: data.photoUrl,
      }));

      updateUser({ photo_url: data.photoUrl });

      showToast('Profile picture updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setPictureUploading(false);
    }
  };

  if (loading) {
    return (
      <div className={styles.loadingPage}>
        <div className={styles.loadingSpinner} />
        <p>Loading your profile...</p>
      </div>
    );
  }

  const displayName =
    profile?.first_name || profile?.last_name
      ? `${profile?.first_name || ''} ${profile?.last_name || ''}`.trim()
      : profile?.email || 'Administrator';

  const initials = displayName
    .split(' ')
    .map((name) => name.charAt(0))
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const roleFields = ROLE_FIELDS[user?.role] || ROLE_FIELDS.admin;

  return (
    <div className={styles.page}>
      <section className={styles.profileHero}>
        <div className={styles.heroBackground} />

        <div className={styles.profileContent}>
          <div className={styles.avatarWrapper}>
            {profile?.photo_url ? (
              <img
                src={profile.photo_url}
                alt="Profile"
                className={styles.avatar}
              />
            ) : (
              <div className={styles.avatarPlaceholder}>{initials}</div>
            )}

            <button
              type="button"
              className={styles.cameraButton}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setCameraOpen(true);
              }}
              disabled={pictureUploading}
              aria-label="Take a profile photo"
              aria-haspopup="dialog"
              title="Take a profile photo"
            >
              <Camera size={16} aria-hidden="true" />
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void uploadPicture(file);
              }}
              className={styles.hiddenInput}
            />
          </div>

          <div className={styles.profileIdentity}>
            <h2>{displayName}</h2>

            <div className={styles.profileMeta}>
              <span>{roleLabels[user?.role] || 'Administrator'}</span>

              <span className={styles.dot}>•</span>

              <span>{profile?.email}</span>
            </div>
          </div>

          <button
            type="button"
            className={styles.photoButton}
            onClick={() => fileInputRef.current?.click()}
            disabled={pictureUploading}
          >
            <ImagePlus size={16} aria-hidden="true" />

            {pictureUploading ? 'Uploading...' : 'Change Photo'}
          </button>
        </div>
      </section>
      {cameraOpen && <ProfileCameraDialog onClose={() => setCameraOpen(false)} onSelect={uploadPicture} />}

      <div className={styles.sectionSwitcher}>
        <button
          type="button"
          className={`${styles.switcherButton} ${activeSection === 'profile' ? styles.switcherButtonActive : ''}`}
          onClick={() => setActiveSection('profile')}
        >
          <User size={16} />
          Profile Info
        </button>
        <button
          type="button"
          className={`${styles.switcherButton} ${activeSection === 'security' ? styles.switcherButtonActive : ''}`}
          onClick={() => setActiveSection('security')}
        >
          <ShieldCheck size={16} />
          Account Security
        </button>
      </div>

      <div className={styles.contentGrid}>
        <section className={`${styles.card} ${activeSection === 'profile' ? styles.cardActiveMobile : ''}`}>
          <div className={styles.cardHeader}>
            <div className={styles.cardIcon}>
              <User size={18} />
            </div>

            <div>
              <h3>Profile Information</h3>
              <p>Update your personal information.</p>
            </div>
          </div>

          <form
            className={styles.form}
            onSubmit={editing ? handleSaveProfile : undefined}
            noValidate
          >
            <div className={styles.formGrid}>
              <div className={styles.field}>
                <label>First Name</label>

                <div className={styles.inputWrapper}>
                  <User size={17} />

                  <input
                    name="first_name"
                    value={form.first_name}
                    onChange={handleFieldChange}
                    disabled={!editing || saving}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label>Last Name</label>

                <div className={styles.inputWrapper}>
                  <User size={17} />

                  <input
                    name="last_name"
                    value={form.last_name}
                    onChange={handleFieldChange}
                    disabled={!editing || saving}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label>Email</label>

                <div className={styles.inputWrapper}>
                  <Mail size={17} />

                  <input
                    name="email"
                    type="email"
                    value={form.email}
                    onChange={handleFieldChange}
                    disabled={!editing || saving}
                  />
                </div>

                <small className={styles.helperText}>
                  This is the email you use to sign in.
                </small>
              </div>

              <div className={styles.field}>
                <label>Phone</label>

                <div className={styles.inputWrapper}>
                  <Phone size={17} />

                  <input
                    name="phone"
                    value={form.phone}
                    onChange={handleFieldChange}
                    disabled={!editing || saving}
                  />
                </div>
              </div>

              {roleFields.map((field) => {
                const Icon = field.icon || User;

                return (
                  <div className={styles.field} key={field.name}>
                    <label>{field.label}</label>

                    <div className={styles.inputWrapper}>
                      <Icon size={17} />

                      <input
                        type={field.type || 'text'}
                        value={profile?.[field.name] || ''}
                        onChange={(e) =>
                          handleRoleFieldChange(field.name, e.target.value)
                        }
                        disabled={!editing || saving}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className={styles.formFooter}>
              {editing ? (
                <>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={handleCancelEdit}
                    disabled={saving}
                  >
                    <X size={17} />
                    Cancel
                  </button>

                  <button
                    type="submit"
                    className={styles.primaryButton}
                    disabled={saving}
                  >
                    <Save size={17} />

                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={handleEdit}
                >
                  <Edit size={17} />
                  Edit Profile
                </button>
              )}
            </div>
          </form>
        </section>

        <section className={`${styles.card} ${activeSection === 'security' ? styles.cardActiveMobile : ''}`}
          ref={section === 'security' ? (node) => { node?.scrollIntoView({ block: 'start' }); } : undefined}>
          <div className={styles.cardHeader}>
            <div className={styles.cardIcon}>
              <ShieldCheck size={18} />
            </div>

            <div>
              <h3>Account Security</h3>
              <p>Protect your account and password.</p>
            </div>
          </div>

          <div className={styles.securityBanner}>
            <div className={styles.securityIcon}>
              <Lock size={20} />
            </div>

            <div>
              <strong>Password</strong>

              <p>
                Use a strong password that you don't use elsewhere.
              </p>
            </div>
          </div>

          <form
            className={styles.form}
            onSubmit={handleChangePassword}
            noValidate
          >
            <div className={styles.field}>
              <label>Current Password</label>

              <div className={styles.inputWrapper}>
                <Lock size={17} />

                <input
                  type="password"
                  name="currentPassword"
                  value={pwdForm.currentPassword}
                  onChange={handlePwdChange}
                  disabled={passwordSaving}
                  required
                />
              </div>
            </div>

            <div className={styles.field}>
              <label>New Password</label>

              <div className={styles.inputWrapper}>
                <KeyRound size={17} />

                <input
                  type="password"
                  name="newPassword"
                  value={pwdForm.newPassword}
                  onChange={handlePwdChange}
                  disabled={passwordSaving}
                  minLength={MIN_PASSWORD_LENGTH}
                  required
                />
              </div>
            </div>

            <div className={styles.field}>
              <label>Confirm New Password</label>

              <div className={styles.inputWrapper}>
                <KeyRound size={17} />

                <input
                  type="password"
                  name="confirmPassword"
                  value={pwdForm.confirmPassword}
                  onChange={handlePwdChange}
                  disabled={passwordSaving}
                  minLength={MIN_PASSWORD_LENGTH}
                  required
                />
              </div>
            </div>

            <div className={styles.passwordHint}>
              <span className={styles.checkCircle}>✓</span>
              {PASSWORD_REQUIREMENTS_TEXT}
            </div>

            <button
              type="submit"
              className={styles.secondaryButton}
              disabled={passwordSaving}
            >
              <Lock size={17} />

              {passwordSaving ? 'Changing...' : 'Change Password'}

              <ChevronRight size={17} />
            </button>
          </form>
          <AccountDevices />
        </section>
      </div>

      {/* ADDITIONAL SETTINGS */}
      <section className={styles.additionalCard}>
        <div className={styles.cardHeader}>
          <div className={styles.cardIcon}>
            <Settings size={18} />
          </div>

          <div>
            <h3>Additional Settings</h3>
            <p>Customize your experience.</p>
          </div>
        </div>

        <div className={styles.form}>
          <div className={styles.field}>
            <label>Theme</label>
            <div className={styles.inputWrapper} style={{ height: 'auto', minHeight: '43px' }}>
              <button
                type="button"
                className={styles.themeButton}
                onClick={toggleTheme}
                aria-pressed={theme === 'dark'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  width: '100%',
                  padding: '10px 16px',
                  border: '1px solid #dcc9cf',
                  borderRadius: '9px',
                  background: '#ffffff',
                  color: '#26313f',
                  fontFamily: 'inherit',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
                <span
                  style={{
                    width: '38px',
                    height: '20px',
                    borderRadius: '999px',
                    background: theme === 'dark' ? '#8b1e2d' : '#dcc9cf',
                    position: 'relative',
                    transition: 'background 0.15s ease',
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      top: '2px',
                      left: theme === 'dark' ? '20px' : '2px',
                      width: '16px',
                      height: '16px',
                      borderRadius: '50%',
                      background: '#ffffff',
                      transition: 'left 0.15s ease',
                    }}
                  />
                </span>
              </button>
            </div>
            <small className={styles.helperText}>
              Theme
            </small>
          </div>
          <div className={styles.field}>
            <label>Skip Splash Screen</label>
            <div className={styles.inputWrapper} style={{ height: 'auto', minHeight: '43px' }}>
              <button
                type="button"
                onClick={async () => {
                  const next = !skipSplashScreen;
                  setSkipSplashScreen(next);
                  localStorage.setItem('wim-skip-splash-screen', String(next));
                  try {
                    await updateAdminProfile({ skip_splash_screen: next });
                    updateUser({ skip_splash_screen: next });
                  } catch (err) {
                    setSkipSplashScreen(!next);
                    localStorage.setItem('wim-skip-splash-screen', String(!next));
                    showToast(err.message, 'error');
                  }
                }}
                aria-pressed={skipSplashScreen}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  width: '100%',
                  padding: '10px 16px',
                  border: '1px solid #dcc9cf',
                  borderRadius: '9px',
                  background: '#ffffff',
                  color: '#26313f',
                  fontFamily: 'inherit',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                <span>{skipSplashScreen ? 'ON' : 'OFF'}</span>
                <span
                  style={{
                    width: '38px',
                    height: '20px',
                    borderRadius: '999px',
                    background: skipSplashScreen ? '#8b1e2d' : '#dcc9cf',
                    position: 'relative',
                    transition: 'background 0.15s ease',
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      top: '2px',
                      left: skipSplashScreen ? '20px' : '2px',
                      width: '16px',
                      height: '16px',
                      borderRadius: '50%',
                      background: '#ffffff',
                      transition: 'left 0.15s ease',
                    }}
                  />
                </span>
              </button>
            </div>
            <small className={styles.helperText}>
              Skip the splash screen when opening the system.
            </small>
          </div>
        </div>
      </section>

      <section className={styles.accountCard}>
        <div className={styles.accountItem}>
          <div className={styles.accountItemIcon}>
            <User size={18} />
          </div>

          <div className={styles.accountItemText}>
            <span>Account Type</span>
            <strong>{roleLabels[user?.role] || 'Administrator'}</strong>
          </div>
        </div>

        <div className={styles.accountItem}>
          <div className={styles.accountItemIcon}>
            <ShieldCheck size={18} />
          </div>

          <div className={styles.accountItemText}>
            <span>Account Status</span>
            <strong className={styles.activeStatus}>Active</strong>
          </div>
        </div>

        <div className={styles.accountItem}>
          <div className={styles.accountItemIcon}>
            <Mail size={18} />
          </div>

          <div className={styles.accountItemText}>
            <span>Email</span>
            <strong>{profile?.email || 'Not provided'}</strong>
          </div>
        </div>
      </section>
    </div>
  );
}
