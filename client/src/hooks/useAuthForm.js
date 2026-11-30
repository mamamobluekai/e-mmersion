import { useCallback, useState } from 'react';
import { loginUser, registerUser } from '../api/authApi';
import { getErrorMessage, getLoginErrorTitle } from '../utils/errors';
import { getPasswordFormProblem } from '../utils/passwordPolicy';
import { useToast } from '../components/admin/toastContext';

function savedChallenge(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (saved?.challengeId && Date.parse(saved.expiresAt) + 10 * 60_000 > Date.now()) return saved;
    sessionStorage.removeItem(key);
  } catch {
    // Sign-in still works when browser storage is unavailable.
  }
  return null;
}

export function useAuthForm(onAuthSuccess, initialRole) {
  const { showToast } = useToast();
  const challengeKey = `wim-${initialRole}-sign-in-challenge`;
  const [challenge, updateChallenge] = useState(() => savedChallenge(challengeKey));
  const [mode, setMode] = useState('login');
  const [role, setRole] = useState(() => challenge?.role ?? initialRole);
  const [form, setForm] = useState({
    studentId: '',
    firstName: '',
    middleName: '',
    lastName: '',
    section: '',
    strand: '',
    school: '',
    gender: '',
    email: '',
    password: '',
    confirmPassword: '',
    phone: '',
  });
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loginSuccess, setLoginSuccess] = useState(null);
  const [remember, setRemember] = useState(false);

  const setChallenge = useCallback((value) => {
    updateChallenge(value);
    try {
      if (value) {
        const { challengeId, maskedEmail, expiresAt, resendAt, role } = value;
        sessionStorage.setItem(challengeKey, JSON.stringify({ challengeId, maskedEmail, expiresAt, resendAt, role }));
      } else {
        sessionStorage.removeItem(challengeKey);
      }
    } catch {
      // The active form keeps working without storage.
    }
  }, [challengeKey]);

  function finishLogin(data) {
    setChallenge(null);
    onAuthSuccess?.(data);
    setLoginSuccess(data.user.role);
    showToast(`Welcome back, ${data.user.first_name || data.user.email}!`, 'success');
  }

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    if (error) setError('');
    if (message) setMessage('');
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');
    setLoginSuccess(null);

    // The student picks their own password at registration and keeps it. Check
    // it here as well as on the server so the rule is explained before submit
    // rather than after a round trip.
    if (mode === 'register') {
      const problem = getPasswordFormProblem(form.password, form.confirmPassword);
      if (problem) {
        setError(problem);
        setLoading(false);
        return;
      }
    }

    try {
      const payload = mode === 'login'
        ? { email: form.email, password: form.password, role, rememberMe: remember }
        : {
            studentId: form.studentId,
            firstName: form.firstName,
            middleName: form.middleName,
            lastName: form.lastName,
            section: form.section,
            strand: form.strand,
            school: form.school,
            gender: form.gender,
            email: form.email,
            password: form.password,
            confirmPassword: form.confirmPassword,
            phone: form.phone,
            role: 'student',
          };

      const data = mode === 'login'
        ? await loginUser(payload)
        : await registerUser(payload);

      if (mode === 'login') {
        if (data.otpRequired) {
          setChallenge({ ...data, role });
          setForm((current) => ({ ...current, password: '' }));
          return;
        }
        finishLogin(data);
      } else {
        setMessage(data.message || 'Account created successfully.');
      }

      setForm({
        studentId: '',
        firstName: '',
        middleName: '',
        lastName: '',
        section: '',
        strand: '',
        school: '',
        gender: '',
        email: '',
        password: '',
        confirmPassword: '',
        phone: '',
      });
    } catch (err) {
      if (mode === 'login') {
        // Sign-in failures go to a toast. err.code says which one it was -
        // wrong password, wrong role, locked, pending - and err.message is
        // the server's explanation of what to do about it.
        showToast(`${getLoginErrorTitle(err.code)}: ${err.message}`, 'error', 7000);
      } else {
        // Registration keeps its inline alert: it sits on the form next to the
        // fields that caused it, and the user stays on the page to fix them.
        setError(getErrorMessage(err.message));
      }
    } finally {
      setLoading(false);
    }
  };

  return { mode, setMode, role, setRole, form, handleChange, loading, message, setMessage, error, setError,
    handleSubmit, loginSuccess, challenge, setChallenge, finishLogin, remember, setRemember };
}
