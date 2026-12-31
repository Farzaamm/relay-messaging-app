import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function Register() {
  const [form, setForm] = useState({
    username: '',
    email: '',
    displayName: '',
    password: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const { register } = useAuth();
  const navigate = useNavigate();

  function handleChange(event) {
    const { name, value } = event.target;

    setForm((currentForm) => ({
      ...currentForm,
      [name]: value,
    }));
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      await register(
        form.username,
        form.email,
        form.password,
        form.displayName
      );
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
        <p className="eyebrow">GET STARTED</p>
        <h1>Make room for better conversations.</h1>
        <p className="muted">
          Create your Relay account. It only takes a moment.
        </p>

        <form onSubmit={submit} className="auth-form">
          {error && <p className="alert">{error}</p>}

          <label>
            Username
            <input
              name="username"
              value={form.username}
              onChange={handleChange}
              minLength="3"
              maxLength="24"
              pattern="[A-Za-z0-9_]+"
              required
              placeholder="your_username"
            />
          </label>

          <label>
            Email address
            <input
              name="email"
              type="email"
              value={form.email}
              onChange={handleChange}
              required
              placeholder="you@example.com"
            />
          </label>

          <label>
            Display name <span className="muted">(optional)</span>
            <input
              name="displayName"
              value={form.displayName}
              onChange={handleChange}
              maxLength="50"
              placeholder="How people see you"
            />
          </label>

          <label>
            Password
            <input
              name="password"
              type="password"
              value={form.password}
              onChange={handleChange}
              minLength="10"
              maxLength="128"
              required
              placeholder="At least 10 characters"
            />
          </label>

          <button className="primary-btn" disabled={busy}>
            {busy ? 'Creating account…' : 'Create account'}
          </button>
        </form>

        <div className="auth-foot">
          Already have an account? <Link to="/login">Sign in</Link>
        </div>
      </section>
    </main>
  );
}
