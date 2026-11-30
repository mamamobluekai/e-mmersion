import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { openEmailActivation, submitEmailActivation } from '../../api/authApi';
import { getLoginPage } from '../../config/login';
import TermsAgreementGate from '../../components/auth/TermsAgreementGate';
import { PasswordForm } from './SetPassword';
import styles from './SetPassword.module.css';

export default function EmailActivation() {
  const { key, hash, pathname, search } = useLocation();
  const query = new URLSearchParams(search);
  const token = new URLSearchParams(hash.slice(1)).get('activate');
  const role = query.get('role');
  const setupId = query.get('setup');
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [termsError, setTermsError] = useState('');
  const request = useRef(null);
  const requestKey = `${key}:${attempt}`;
  const current = result?.requestKey === requestKey ? result : null;
  const setup = current?.setup;
  const loginRole = setup?.role ?? role;
  const loginPage = getLoginPage(loginRole);

  useEffect(() => {
    if (!token && !setupId) return;
    if (request.current?.key !== requestKey) {
      request.current = {
        key: requestKey,
        promise: openEmailActivation(token ? { token, role } : { setupId, role }),
      };
    }
    let active = true;
    request.current.promise.then((details) => {
      if (!active) return;
      if (token) {
        const resumeQuery = new URLSearchParams({ role: details.role, setup: details.setupId });
        window.history.replaceState(window.history.state, '', `${pathname}?${resumeQuery}`);
      }
      setTermsError('');
      setResult({ requestKey, setup: details });
    }).catch((error) => {
      if (active) setResult({ requestKey, error });
    });
    return () => { active = false; };
  }, [pathname, requestKey, role, setupId, token]);

  async function answerTerms(accepted) {
    if (busy) return;
    setBusy(true);
    setTermsError('');
    try {
      await submitEmailActivation(accepted ? 'terms' : 'cancel', { setupId: setup.setupId });
      if (accepted) setResult({ requestKey, setup: { ...setup, termsAccepted: true } });
      else navigate(loginPage, { replace: true, state: { loginRole } });
    } catch (error) {
      if (error.status === 400) setResult({ requestKey, error });
      else setTermsError(error.message);
    } finally {
      setBusy(false);
    }
  }

  if (setup?.termsAccepted) return <PasswordForm key={setup.setupId} emailSetup={setup} />;
  if (setup) return <TermsAgreementGate busy={busy} error={termsError} onAgree={() => answerTerms(true)} onCancel={() => answerTerms(false)} />;

  const missing = !token && !setupId;
  const error = current?.error;
  return (
    <div className={styles.shell}>
      <main className={styles.container}>
        <div className={styles.card}>
          <div className={styles.cardHeader}><h1>Activate your account</h1></div>
          {missing || error ? (
            <>
              <p className={`${styles.alert} ${styles.errorAlert}`} role="alert">
                {error?.message ?? 'Open the Verify and continue link in your sign-in email.'}
              </p>
              <div className={styles.buttonStack}>
                {error && error.status !== 400 && (
                  <button className={styles.btn} type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
                )}
                <Link className={styles.secondaryBtn} to={loginPage} state={{ loginRole }}>Back to sign in</Link>
              </div>
            </>
          ) : (
            <div className={styles.loadingState} role="status">
              <div className={styles.spinner} /> Opening account setup…
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
