import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState({});

  const { login } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    api('/auth/oauth/providers')
      .then(setProviders)
      .catch(() => setProviders({}));
  }, []);

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      await login(email, password);
      navigate('/');
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark">r</div>
        <p className="eyebrow">WELCOME BACK</p>
        <h1>Good to see you.</h1>
        <p className="muted">
          Sign in to pick up where the conversation left off.
        </p>

        <form onSubmit={submit} className="auth-form">
          {error && <p className="alert">{error}</p>}

          <label>
            Email address
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              placeholder="you@example.com"
            />
          </label>

          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              placeholder="Your password"
            />
          </label>

          <button className="primary-btn" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <div className="oauth-links">
          {providers.google && (
            <a href="/api/auth/oauth/google">Continue with Google</a>
          )}
          {providers.github && (
            <a href="/api/auth/oauth/github">Continue with GitHub</a>
          )}
          {providers.apple && (
            <a href="/api/auth/oauth/apple">Continue with Apple</a>
          )}
        </div>

        <div className="auth-foot">
          New to Relay? <Link to="/register">Create an account</Link>
        </div>
      </section>
    </main>
  );
}
