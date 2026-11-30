import { useLocation } from 'react-router-dom';
import AuthForm from '../../components/auth/AuthForm';
import './LoginAndFRegister.css';

function LoginAndFRegister({ onAuthSuccess, initialRole, allowRoleSwitch }) {
  const { search, state } = useLocation();
  const linkRole = new URLSearchParams(search).get('role');
  const requestedRole = ['teacher', 'coordinator'].includes(linkRole) ? linkRole : state?.loginRole;
  const startingRole = allowRoleSwitch && ['teacher', 'coordinator'].includes(requestedRole)
    ? requestedRole : initialRole;
  return <AuthForm key={startingRole} onAuthSuccess={onAuthSuccess} initialRole={startingRole} allowRoleSwitch={allowRoleSwitch} />;
}

export default LoginAndFRegister;
