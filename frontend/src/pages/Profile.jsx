import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function Profile() {
  const { user, updateProfile, logout } = useAuth();
  const [form, setForm] = useState({
    displayName: user?.displayName || '',
    bio: user?.bio || '',
    avatarUrl: user?.avatarUrl || '',
  });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  function handleChange(event) {
    const { name, value } = event.target;

    setForm((currentForm) => ({
      ...currentForm,
      [name]: value,
    }));
  }

  async function saveProfile(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);

    try {
      await updateProfile(form);
      setMessage('Your profile has been updated.');
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await logout();
      navigate('/login');
    } catch (logoutError) {
      setError(logoutError.message);
    }
  }

  return (
    <main className="profile-page">
      <header className="profile-top">
        <Link to="/" className="brand">
          <span className="brand-mark small">r</span> relay
        </Link>
        <Link to="/" className="back-link">
          ← Back to messages
        </Link>
      </header>

      <section className="profile-card">
        <p className="eyebrow">YOUR ACCOUNT</p>
        <h1>Profile settings</h1>
        <p className="muted">Manage how you appear to people on Relay.</p>

        <div className="profile-identity">
          <span className="profile-avatar">
            {(user?.displayName || '?').slice(0, 1).toUpperCase()}
          </span>
          <div>
            <h2>{user?.displayName}</h2>
            <p>@{user?.username}</p>
            <small>{user?.email}</small>
          </div>
        </div>

        <form onSubmit={saveProfile} className="profile-form">
          {message && <p className="success-alert">{message}</p>}
          {error && <p className="alert">{error}</p>}

          <label>
            Display name
            <input
              name="displayName"
              value={form.displayName}
              onChange={handleChange}
              maxLength="50"
              required
            />
          </label>

          <label>
            Bio
            <textarea
              name="bio"
              value={form.bio}
              onChange={handleChange}
              rows="4"
              maxLength="280"
              placeholder="A little about you…"
            />
          </label>

          <label>
            Avatar image URL <span className="muted">(optional)</span>
            <input
              name="avatarUrl"
              type="url"
              value={form.avatarUrl}
              onChange={handleChange}
              placeholder="https://…"
            />
          </label>

          <button className="primary-btn" disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </form>

        <div className="profile-danger">
          <div>
            <b>Sign out of Relay</b>
            <p>This will end your current session on this device.</p>
          </div>
          <button onClick={signOut}>Log out</button>
        </div>
      </section>
    </main>
  );
}
