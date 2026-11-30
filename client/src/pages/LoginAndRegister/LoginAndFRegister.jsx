import { Navigate, useLocation } from 'react-router-dom';
import AuthForm from '../../components/auth/AuthForm';
import './LoginAndFRegister.css';

function LoginAndFRegister({ onAuthSuccess, initialRole, allowRoleSwitch }) {
  const { hash, search, state } = useLocation();
  const linkRole = new URLSearchParams(search).get('role');
  const requestedRole = ['teacher', 'coordinator'].includes(linkRole) ? linkRole : state?.loginRole;
  const startingRole = allowRoleSwitch && ['teacher', 'coordinator'].includes(requestedRole)
    ? requestedRole : initialRole;
  const legacyToken = new URLSearchParams(hash.slice(1)).get('sign-in');
  if (legacyToken) return <Navigate to={`/activate-account?role=${startingRole}#activate=${encodeURIComponent(legacyToken)}`} replace />;
  return <AuthForm key={startingRole} onAuthSuccess={onAuthSuccess} initialRole={startingRole} allowRoleSwitch={allowRoleSwitch} />;
}

export default LoginAndFRegister;
