import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAdminAuth } from '../../context/useAdminAuth';
import { getLoginErrorTitle } from '../../utils/errors';
import { useToast } from '../../components/admin/toastContext';
import SplashScreen from '../../components/auth/SplashScreen';
import LoginOtpForm from '../../components/auth/LoginOtpForm';
import styles from './AdminLogin.module.css';


export default function AdminLogin() {
  const navigate = useNavigate();
  const openSecurity = useLocation().state?.securityRole === 'admin';
  const { login, finishLogin } = useAdminAuth();
  const { showToast } = useToast();

  const [form, setForm] = useState({
    email: '',
    password: '',
  });

  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const [remember, setRemember] = useState(false);

  function openDashboard() {
    navigate(openSecurity ? '/dashboard/admin/settings/security' : '/dashboard/admin', { replace: true });
  }

  // Failures are reported as a toast rather than as text above the form. The
  // server names the exact reason (wrong password, wrong account type, locked,
  // pending...) and the code labels it, so an inline block that appears and
  // disappears with every keystroke was both less clear and less readable.
  const handleChange = (e) => {
    const { name, value } = e.target;

    setForm((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    setLoading(true);

    try {
      const data = await login({
        email: form.email,
        password: form.password,
        rememberMe: remember,
      });

      if (data.otpRequired) {
        setChallenge(data);
        setForm((current) => ({ ...current, password: '' }));
        return;
      }
      openDashboard();
    } catch (err) {
      // err.code identifies the failure; err.message is the server's full
      // explanation. Both are shown so the user knows what to change.
      showToast(`${getLoginErrorTitle(err.code)}: ${err.message}`, 'error', 7000);
    } finally {
      setLoading(false);
    }
  };

  const storedSkipSplash = (() => {
    try {
      const val = localStorage.getItem('wim-skip-splash-screen');
      if (val === null) return true;
      return val !== 'false';
    } catch {
      return true;
    }
  })();

  const content = (
    <div className={styles.shell}>
      <div className={styles.overlay} />

      <div className={styles.card}>
        <div className={styles.brand}>
          <img
            src="/logo.png"
            alt="e-MMERSION Logo"
            className={styles.logo}
          />

          <h2>e-MMERSION</h2>

          <p>Work Immersion Monitoring System</p>
        </div>

        <div className={styles.divider} />

        {challenge ? <LoginOtpForm initialChallenge={challenge} role="admin" submitClass={styles.submitBtn}
          onBack={() => setChallenge(null)} onSuccess={(data) => {
            finishLogin(data);
            showToast('Sign-in verified.', 'success');
            openDashboard();
          }} /> : <>
        <div className={styles.headerBlock}>
          <h1>Admin Login</h1>
          <p>Sign in to access the administration dashboard.</p>
        </div>

        <form
          onSubmit={handleSubmit}
          noValidate
          className={styles.form}
        >
          <div className={styles.field}>
            <label htmlFor="email">
              Email address
            </label>

            <div className={styles.inputWrap}>
              <svg
                className={styles.inputIcon}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="14"
                  rx="2"
                />
                <path d="m3 7 9 6 9-6" />
              </svg>

              <input
                id="email"
                name="email"
                type="email"
                placeholder="admin@wims.edu.ph"
                value={form.email}
                onChange={handleChange}
                required
                autoComplete="username"
              />
            </div>
          </div>

          <div className={styles.field}>
            <label htmlFor="password">
              Password
            </label>

            <div className={styles.inputWrap}>
              <svg
                className={styles.inputIcon}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect
                  x="4"
                  y="10"
                  width="16"
                  height="11"
                  rx="2"
                />
                <path d="M8 10V7a4 4 0 0 1 8 0v3" />
              </svg>

              <input
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                placeholder="••••••••"
                value={form.password}
                onChange={handleChange}
                required
                autoComplete="current-password"
                className={styles.passwordInput}
              />

              <button
                type="button"
                className={styles.eyeBtn}
                onClick={() =>
                  setShowPassword((value) => !value)
                }
                aria-label={
                  showPassword
                    ? 'Hide password'
                    : 'Show password'
                }
              >
                {showPassword ? (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M3 3l18 18" />
                    <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                    <path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c5 0 8.5 4 9.5 6-.4.9-1.4 2.4-3 3.7" />
                    <path d="M6.2 6.2C3.9 7.7 2.8 9.5 2.5 10c1 2 4.5 6 9.5 6 1 0 2-.2 2.9-.5" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
                    <circle
                      cx="12"
                      cy="12"
                      r="2.5"
                    />
                  </svg>
                )}
              </button>
            </div>

            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) =>
                  setShowPassword(e.target.checked)
                }
              />

              <span>Show password</span>
            </label>
          </div>

          <label className={styles.checkboxRow}>
            <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
            <span>Remember me</span>
          </label>
          <div className={styles.forgotRow}>
            <span>Forgot Password?</span>

            <button
              type="button"
              className={styles.forgotBtn}
              onClick={() => navigate('/forgot-password', { state: { loginRole: 'admin' } })}
            >
              click here
            </button>
          </div>

          <button
            type="submit"
            className={styles.submitBtn}
            disabled={loading}
          >
            {loading ? (
              <>
                <span
                  className={styles.spinner}
                  aria-hidden="true"
                />
                Signing in...
              </>
            ) : (
              'Login'
            )}
          </button>

        </form>

        <div className={styles.signupText}>
          <span>Not an admin?</span>{' '}
          <button
            type="button"
            className={styles.linkBtn}
            onClick={() => navigate('/login')}
          >
            Student/Teacher login
          </button>
        </div>
        </>}
      </div>
    </div>
  );
  return storedSkipSplash ? content : (
    <SplashScreen variant="admin">
      {content}
    </SplashScreen>
  );
}
