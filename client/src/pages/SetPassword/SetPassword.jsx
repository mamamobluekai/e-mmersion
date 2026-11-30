import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  KeyRound,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ShieldCheck,
  Loader2,
  ArrowLeft,
  Info,
} from 'lucide-react';

import { resetPassword, submitEmailActivation, verifyResetToken } from '../../api/authApi';
import { setActivationPassword } from '../../api/userApi';
import { useAuth } from '../../context/AuthContext';
import { getPasswordFormProblem, MIN_PASSWORD_LENGTH, PASSWORD_RULES } from '../../utils/passwordPolicy';
import { getLoginPage, needsPasswordSetup } from '../../config/login';
import styles from './SetPassword.module.css';

export default function SetPassword() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const linkRole = searchParams.get('role');
  return <PasswordForm key={token} token={token} linkRole={linkRole} />;
}

export function PasswordForm({ token, linkRole, emailSetup }) {
  const returnRole = useLocation().state?.loginRole;
  const navigate = useNavigate();
  const { user, updateUser, login } = useAuth();

  const activationMode = !token && (Boolean(emailSetup) || needsPasswordSetup(user));

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [verification, setVerification] = useState(null);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState(false);
  const tokenState = token ? verification?.state ?? 'verifying'
    : activationMode ? 'activation' : 'missing';
  const loginRole = verification?.role ?? emailSetup?.role ?? (activationMode ? user.role : returnRole ?? linkRole);

  useEffect(() => {
    if (!token) return;

    let active = true;

    verifyResetToken(token)
      .then((data) => {
        if (active) setVerification({ state: 'valid', role: data.role });
      })
      .catch((err) => {
        if (!active) return;
        const invalid = [400, 401].includes(err.status);
        setVerification({ state: invalid ? 'invalid' : 'retry', error: err.message });
      });

    return () => {
      active = false;
    };
  }, [token, attempt]);

  const results = useMemo(
    () => PASSWORD_RULES.map((rule) => ({ ...rule, met: Boolean(password) && rule.test(password) })),
    [password],
  );

  const metCount = results.filter((rule) => rule.met).length;
  const strengthLabel = !password
    ? 'Enter a password'
    : metCount === PASSWORD_RULES.length
      ? 'Meets all requirements'
      : `${metCount} of ${PASSWORD_RULES.length} requirements met`;

  const passwordsMatch =
    confirmPassword.length > 0 && password === confirmPassword;

  const canSetPassword = tokenState === 'valid' || tokenState === 'activation';
  const blocked = !canSetPassword || loading;

  if (activationMode && !emailSetup && !user.terms_accepted) {
    return <Navigate to={`/dashboard/${user.role}`} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (blocked) return;

    const problem = getPasswordFormProblem(password, confirmPassword);
    if (problem) {
      setError(problem);
      return;
    }

    setLoading(true);
    setError('');

    try {
      if (emailSetup) {
        const data = await submitEmailActivation('finish', { setupId: emailSetup.setupId, password, confirmPassword });
        login(data);
        navigate(`/dashboard/${data.user.role}`, { replace: true });
        return;
      }

      if (activationMode) {
        const data = await setActivationPassword(password, confirmPassword);
        updateUser({
          ...data.user,
          must_change_password: false,
          temporary_password_expires_at: null,
        });
        navigate(`/dashboard/${user.role}`, { replace: true });
        return;
      }

      await resetPassword({ token, password, confirmPassword });
      setCompleted(true);
    } catch (err) {
      if (token && err.status === 401) {
        setVerification({ state: 'invalid', role: loginRole, error: err.message });
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.shell}>
      <div className={styles.container}>
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <div className={styles.headerIcon}>
              <KeyRound size={24} />
            </div>

            <h1>{completed ? 'Password set' : 'Set your password'}</h1>

            {completed ? null : activationMode ? (
              <p>
                {emailSetup ? 'Your email is verified.' : 'Your temporary password is verified.'}{' '}
                Create a permanent password to activate your account.
              </p>
            ) : (
              <p>
                Choose a strong password you don&apos;t use anywhere else.
              </p>
            )}
          </div>

          {completed && (
            <div className={styles.verifiedState}>
              <span className={styles.verifiedIcon} aria-hidden="true">
                <CheckCircle2 size={30} strokeWidth={1.9} />
              </span>

              <p className={styles.verifiedText}>
                You can now sign in with your new password.
              </p>
              <Link to={getLoginPage(loginRole)} state={{ loginRole }} className={styles.btn}>
                Back to login
              </Link>
            </div>
          )}

          {!completed && tokenState === 'verifying' && (
            <div className={styles.loadingState} role="status">
              <div className={styles.spinner} />
              Verifying your reset link...
            </div>
          )}

          {!completed && tokenState === 'retry' && (
            <>
              <div className={`${styles.alert} ${styles.errorAlert}`} role="alert">
                <AlertCircle size={17} />
                <span>{verification.error}</span>
              </div>
              <div className={styles.buttonStack}>
                <button type="button" className={styles.btn} onClick={() => {
                  setVerification(null);
                  setAttempt((value) => value + 1);
                }}>
                  Retry verification
                </button>
              </div>
            </>
          )}

          {!completed && tokenState === 'invalid' && (
            <>
              <div className={`${styles.alert} ${styles.errorAlert}`} role="alert">
                <AlertCircle size={17} />
                <span>
                  This reset link is invalid, has expired, or has already been used.
                </span>
              </div>

              <div className={styles.buttonStack} style={{ marginTop: 16 }}>
                <Link to="/forgot-password" state={{ loginRole }} className={styles.btn}>
                  Request a new link
                </Link>
                <Link to={getLoginPage(loginRole)} state={{ loginRole }} className={styles.secondaryBtn}>
                  <ArrowLeft size={16} />
                  Back to login
                </Link>
              </div>
            </>
          )}

          {!completed && tokenState === 'missing' && (
            <>
              <div className={`${styles.alert} ${styles.errorAlert}`}>
                <AlertCircle size={17} />
                <span>
                  Open the secure link from your email to set your password.
                </span>
              </div>

              <div className={styles.buttonStack} style={{ marginTop: 16 }}>
                <Link to="/forgot-password" state={{ loginRole }} className={styles.btn}>
                  Request a reset link
                </Link>
                <Link to={getLoginPage(loginRole)} state={{ loginRole }} className={styles.secondaryBtn}>
                  <ArrowLeft size={16} />
                  Back to login
                </Link>
              </div>
            </>
          )}

          {!completed && canSetPassword && (
            <>
              {tokenState === 'valid' && (
                <div className={`${styles.alert} ${styles.successAlert}`}>
                  <CheckCircle2 size={17} />
                  <span>Your reset link is verified. Set a new password.</span>
                </div>
              )}

              {error && (
                <div className={`${styles.alert} ${styles.errorAlert}`} role="alert">
                  <AlertCircle size={17} />
                  <span>{error}</span>
                </div>
              )}

              <form
                className={styles.form}
                onSubmit={handleSubmit}
                style={{ marginTop: 18 }}
                noValidate
              >
                <div className={styles.field}>
                  <label htmlFor="password">New password</label>

                  <div className={styles.inputWrapper}>
                    <Lock size={18} />

                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="Enter a new password"
                      minLength={MIN_PASSWORD_LENGTH}
                      aria-describedby="password-requirements"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError('');
                      }}
                      disabled={blocked}
                      autoComplete="new-password"
                    />

                    <button
                      type="button"
                      className={styles.toggleBtn}
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      disabled={blocked}
                    >
                      {showPassword ? (
                        <EyeOff size={17} />
                      ) : (
                        <Eye size={17} />
                      )}
                    </button>
                  </div>

                  <div className={styles.strength} id="password-requirements">
                    <div className={styles.strengthTrack}>
                      {results.map(({ key }, index) => (
                        <span
                          key={key}
                          className={`${styles.strengthBar} ${
                            metCount > index
                              ? styles[`strengthBarActive${metCount}`]
                              : ''
                          }`}
                        />
                      ))}
                    </div>

                    <span className={styles.strengthLabel}>{strengthLabel}</span>

                    <div className={styles.rules}>
                      {results.map((rule) => (
                        <span
                          key={rule.key}
                          className={`${styles.rule} ${rule.met ? styles.ruleMet : ''}`}
                        >
                          {rule.met ? (
                            <CheckCircle2 size={13} />
                          ) : (
                            <XCircle size={13} />
                          )}
                          {rule.label}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className={styles.field}>
                  <label htmlFor="confirmPassword">Confirm password</label>

                  <div className={styles.inputWrapper}>
                    <ShieldCheck size={18} />

                    <input
                      id="confirmPassword"
                      type={showConfirm ? 'text' : 'password'}
                      placeholder="Repeat your new password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (error) setError('');
                      }}
                      disabled={blocked}
                      autoComplete="new-password"
                    />

                    <button
                      type="button"
                      className={styles.toggleBtn}
                      onClick={() => setShowConfirm((v) => !v)}
                      aria-label={
                        showConfirm ? 'Hide password' : 'Show password'
                      }
                      disabled={blocked}
                    >
                      {showConfirm ? (
                        <EyeOff size={17} />
                      ) : (
                        <Eye size={17} />
                      )}
                    </button>
                  </div>

                  {confirmPassword.length > 0 && (
                    <p
                      className={`${styles.matchLine} ${
                        passwordsMatch ? styles.matchLineMet : styles.matchLineBad
                      }`}
                    >
                      {passwordsMatch ? (
                        <CheckCircle2 size={14} />
                      ) : (
                        <XCircle size={14} />
                      )}
                      {passwordsMatch
                        ? 'Passwords match'
                        : 'Passwords do not match'}
                    </p>
                  )}
                </div>

                <div className={`${styles.alert} ${styles.infoAlert}`}>
                  <Info size={17} />
                  <span>
                    {activationMode
                      ? 'Your temporary password will stop working after your permanent password is set.'
                      : 'You will be signed out of other devices after this change.'}
                  </span>
                </div>

                <button type="submit" disabled={blocked} className={styles.btn}>
                  {loading ? (
                    <Loader2 size={17} className={styles.spin} />
                  ) : (
                    <KeyRound size={17} />
                  )}
                  {loading ? 'Saving...' : 'Set password'}
                </button>
              </form>

              <p className={styles.footer}>
                <Link to={getLoginPage(loginRole)} state={{ loginRole }} className={styles.backLink}>
                  <ArrowLeft size={13} /> Back to login
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
