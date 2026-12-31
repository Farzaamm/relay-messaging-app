import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { io } from 'socket.io-client';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';

const initials = (value) => (value || '?').trim().slice(0, 1).toUpperCase();

const formatTime = (value) => {
  if (!value) return '';

  return new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function Chat() {
  const { user, logout } = useAuth();

  const [conversations, setConversations] = useState([]);
  const [requests, setRequests] = useState([]);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [tab, setTab] = useState('chats');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [typingUser, setTypingUser] = useState(null);

  const endOfMessagesRef = useRef(null);
  const socketRef = useRef(null);
  const activeConversationIdRef = useRef(null);
  const typingTimerRef = useRef(null);
  const typingStopTimerRef = useRef(null);
  const sendLockRef = useRef(false);

  // Keep socket callbacks pointed at the currently selected conversation.
  activeConversationIdRef.current = active?.id ?? null;

  async function refresh() {
    const [nextConversations, nextRequests] = await Promise.all([
      api('/conversations'),
      api('/requests'),
    ]);

    setConversations(nextConversations);
    setRequests(nextRequests);
  }

  useEffect(() => {
    refresh().catch((error) => setNotice(error.message));

    const socket = io({ withCredentials: true });
    socketRef.current = socket;

    socket.on('connect', () => {
      const conversationId = activeConversationIdRef.current;

      if (conversationId) {
        socket.emit('conversation:join', conversationId);
      }
    });

    socket.on('message:new', (message) => {
      if (message.conversationId === activeConversationIdRef.current) {
        setMessages((currentMessages) => {
          if (currentMessages.some((item) => item.id === message.id)) {
            return currentMessages;
          }

          return [...currentMessages, message];
        });
      }

      refresh().catch(() => {});
    });

    socket.on('typing', (event) => {
      if (
        event.conversationId !== activeConversationIdRef.current ||
        event.userId === user.id
      ) {
        return;
      }

      if (!event.typing) {
        setTypingUser((currentUser) =>
          currentUser?.id === event.userId ? null : currentUser
        );
        return;
      }

      clearTimeout(typingTimerRef.current);
      setTypingUser({
        id: event.userId,
        displayName: event.displayName || 'Someone',
      });

      // Clear stale indicators if a stop event is lost during reconnect.
      typingTimerRef.current = setTimeout(() => {
        setTypingUser(null);
      }, 2500);
    });

    socket.on('receipt:read', (event) => {
      setMessages((currentMessages) =>
        currentMessages.map((message) => {
          const isOwnMessage = message.senderId === user.id;
          const hasBeenRead = new Date(event.readAt) >= new Date(message.createdAt);

          if (!isOwnMessage || !hasBeenRead) {
            return message;
          }

          return {
            ...message,
            readBy: [...new Set([...(message.readBy || []), event.userId])],
          };
        })
      );
    });

    return () => {
      clearTimeout(typingTimerRef.current);
      clearTimeout(typingStopTimerRef.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user.id]);

  // Join and leave rooms whenever the selected conversation changes.
  useEffect(() => {
    const socket = socketRef.current;

    setTypingUser(null);
    clearTimeout(typingTimerRef.current);

    if (!active?.id || !socket?.connected) {
      return undefined;
    }

    socket.emit('conversation:join', active.id);

    return () => {
      socket.emit('conversation:leave', active.id);
    };
  }, [active?.id]);

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const timer = setTimeout(async () => {
      const searchTerm = query.trim();

      if (searchTerm.length < 2) {
        setResults([]);
        return;
      }

      try {
        const users = await api(`/users/search?q=${encodeURIComponent(searchTerm)}`);
        setResults(users);
      } catch (error) {
        setNotice(error.message);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query]);

  async function openConversation(conversation) {
    activeConversationIdRef.current = conversation.id;
    setActive(conversation);
    setMessages([]);
    setDraft('');
    setTypingUser(null);

    try {
      const conversationMessages = await api(
        `/conversations/${conversation.id}/messages`
      );

      // Do not overwrite another conversation if the user switched while loading.
      if (activeConversationIdRef.current === conversation.id) {
        setMessages(conversationMessages);
      }

      await api(`/conversations/${conversation.id}/read`, { method: 'POST' });
    } catch (error) {
      setNotice(error.message);
    }
  }

  function stopTyping() {
    clearTimeout(typingStopTimerRef.current);

    if (activeConversationIdRef.current) {
      socketRef.current?.emit('typing', {
        conversationId: activeConversationIdRef.current,
        typing: false,
      });
    }
  }

  function handleDraftChange(event) {
    const value = event.target.value;
    const conversationId = activeConversationIdRef.current;

    setDraft(value);

    if (!conversationId) return;

    socketRef.current?.emit('typing', {
      conversationId,
      typing: Boolean(value.trim()),
    });

    clearTimeout(typingStopTimerRef.current);

    if (value.trim()) {
      typingStopTimerRef.current = setTimeout(stopTyping, 1200);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();

    // A ref locks synchronously, before React has time to render the disabled button.
    if (sendLockRef.current || !draft.trim() || !active) return;

    sendLockRef.current = true;

    const content = draft.trim();
    const conversationId = active.id;

    setBusy(true);
    stopTyping();

    try {
      const message = await api(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content }),
      });

      if (activeConversationIdRef.current === conversationId) {
        setMessages((currentMessages) => {
          if (currentMessages.some((item) => item.id === message.id)) {
            return currentMessages;
          }

          return [...currentMessages, message];
        });

        setDraft('');
      }

      refresh().catch(() => {});
    } catch (error) {
      setNotice(error.message);
    } finally {
      sendLockRef.current = false;
      setBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function moderateUser(targetUser, action) {
    try {
      if (action === 'block') {
        const confirmed = window.confirm(
          `Block ${targetUser.displayName}? They will not be able to send you private messages.`
        );

        if (!confirmed) return;

        await api(`/users/${targetUser.id}/block`, { method: 'POST' });
        setNotice(`${targetUser.displayName} has been blocked.`);
      } else {
        const reason = window.prompt(`Why are you reporting ${targetUser.displayName}?`);

        if (!reason?.trim()) return;

        await api(`/users/${targetUser.id}/report`, {
          method: 'POST',
          body: JSON.stringify({ reason: reason.trim() }),
        });
        setNotice('Your report has been submitted.');
      }

      setResults((currentResults) =>
        currentResults.filter((item) => item.id !== targetUser.id)
      );
      await refresh();
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function manageGroup() {
    if (!active?.isGroup) return;

    if (active.createdBy !== user.id) {
      const confirmed = window.confirm('Leave this group?');
      if (!confirmed) return;

      try {
        await api(`/conversations/${active.id}/leave`, { method: 'DELETE' });
        setActive(null);
        setMessages([]);
        await refresh();
        setNotice('You left the group.');
      } catch (error) {
        setNotice(error.message);
      }

      return;
    }

    const username = window.prompt(
      'Enter a username to add, or type -username to remove:'
    );

    if (!username) return;

    try {
      const shouldRemove = username.startsWith('-');
      const cleanUsername = username.replace(/^-/, '').replace(/^@/, '');
      const targetUser = await api(`/users/${cleanUsername}`);

      if (shouldRemove) {
        await api(`/conversations/${active.id}/members/${targetUser.id}`, {
          method: 'DELETE',
        });
      } else {
        await api(`/conversations/${active.id}/members`, {
          method: 'POST',
          body: JSON.stringify({ userId: targetUser.id }),
        });
      }

      await refresh();
      setNotice('Group membership updated.');
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function sendMessageRequest(targetUser) {
    try {
      await api('/requests', {
        method: 'POST',
        body: JSON.stringify({ userId: targetUser.id }),
      });

      setNotice(`Message request sent to ${targetUser.displayName}.`);
      setQuery('');
      setResults([]);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function respondToRequest(request, decision) {
    try {
      const response = await api(`/requests/${request.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });

      await refresh();

      if (response.conversationId) {
        const updatedConversations = await api('/conversations');
        const conversation = updatedConversations.find(
          (item) => item.id === response.conversationId
        );

        if (conversation) {
          await openConversation(conversation);
        }
      }

      setNotice(decision === 'accept' ? 'Request accepted.' : 'Request declined.');
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function createGroup() {
    const name = window.prompt('Group name');
    if (!name?.trim()) return;

    const usernames = window.prompt('Enter member usernames separated by commas');
    if (!usernames?.trim()) return;

    try {
      const members = await Promise.all(
        usernames.split(',').map((value) => {
          const username = value.trim().replace(/^@/, '');
          return api(`/users/${username}`);
        })
      );

      const createdConversation = await api('/conversations/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          memberIds: members.map((member) => member.id),
        }),
      });

      await refresh();

      const updatedConversations = await api('/conversations');
      const conversation = updatedConversations.find(
        (item) => item.id === createdConversation.id
      );

      if (conversation) {
        await openConversation(conversation);
      }
    } catch (error) {
      setNotice(error.message);
    }
  }

  function conversationTitle(conversation) {
    if (conversation.isGroup) return conversation.name;

    return (
      conversation.participants.find((participant) => participant.id !== user.id)
        ?.displayName || 'Private chat'
    );
  }

  const activeTitle = active ? conversationTitle(active) : '';

  return (
    <div className="app-shell">
      <aside className={`sidebar ${active ? 'mobile-hidden' : ''}`}>
        <div className="side-top">
          <Link to="/" className="brand">
            <span className="brand-mark small">r</span> relay
            <span className="online-dot" />
          </Link>
          <Link className="profile-chip" to="/profile" title="Edit profile">
            <span className="avatar tiny">{initials(user.displayName)}</span>
          </Link>
        </div>

        <div className="welcome">
          <p className="eyebrow">YOUR WORKSPACE</p>
          <h2>Messages</h2>
          <p className="muted">A quieter place to connect.</p>
        </div>

        <div className="search-wrap">
          <span>⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find people by name…"
            aria-label="Search users"
          />
        </div>

        {results.length > 0 && (
          <div className="search-results">
            {results.map((targetUser) => (
              <div className="search-result" key={targetUser.id}>
                <span className="avatar">{initials(targetUser.displayName)}</span>
                <div className="person-meta">
                  <b>{targetUser.displayName}</b>
                  <small>@{targetUser.username}</small>
                </div>
                <div className="search-actions">
                  <button
                    className="mini-btn"
                    onClick={() => sendMessageRequest(targetUser)}
                  >
                    Request
                  </button>
                  <button
                    className="mini-btn subtle"
                    onClick={() => moderateUser(targetUser, 'block')}
                    title="Block user"
                  >
                    Block
                  </button>
                  <button
                    className="mini-btn subtle"
                    onClick={() => moderateUser(targetUser, 'report')}
                    title="Report user"
                  >
                    Report
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="tabs">
          <button
            className={tab === 'chats' ? 'selected' : ''}
            onClick={() => setTab('chats')}
          >
            Chats <span>{conversations.length}</span>
          </button>
          <button
            className={tab === 'requests' ? 'selected' : ''}
            onClick={() => setTab('requests')}
          >
            Requests <span>{requests.length}</span>
          </button>
        </div>

        <div className="conversation-list">
          {tab === 'chats' ? (
            conversations.length ? (
              conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  className={`conversation-item ${
                    active?.id === conversation.id ? 'active' : ''
                  }`}
                  onClick={() => openConversation(conversation)}
                >
                  <span className="avatar">
                    {initials(conversationTitle(conversation))}
                  </span>
                  <span className="conv-copy">
                    <b>{conversationTitle(conversation)}</b>
                    <small>
                      {conversation.lastMessage?.content || 'Start a conversation'}
                    </small>
                  </span>
                  <span className="conv-time">
                    {formatTime(conversation.lastMessage?.createdAt)}
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-side">
                No conversations yet. Search for someone to send a message request.
              </div>
            )
          ) : requests.length ? (
            requests.map((request) => (
              <div className="request-item" key={request.id}>
                <span className="avatar">{initials(request.sender.displayName)}</span>
                <div className="person-meta">
                  <b>{request.sender.displayName}</b>
                  <small>@{request.sender.username}</small>
                  <div className="request-actions">
                    <button onClick={() => respondToRequest(request, 'accept')}>
                      Accept
                    </button>
                    <button onClick={() => respondToRequest(request, 'decline')}>
                      Decline
                    </button>
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="empty-side">
              You're all caught up. New message requests will appear here.
            </div>
          )}
        </div>

        <div className="side-bottom">
          <button className="group-btn" onClick={createGroup}>
            ＋ Create a group
          </button>
          <div className="account-row">
            <span className="avatar">{initials(user.displayName)}</span>
            <div className="person-meta">
              <b>{user.displayName}</b>
              <small>@{user.username}</small>
            </div>
            <button className="logout-btn" onClick={handleLogout} title="Log out">
              ↗
            </button>
          </div>
        </div>
      </aside>

      <main className={`chat-panel ${!active ? 'mobile-hidden' : ''}`}>
        {active ? (
          <>
            <header className="chat-header">
              <button className="back-btn" onClick={() => setActive(null)}>
                ←
              </button>
              <span className="avatar">{initials(activeTitle)}</span>
              <div className="header-person">
                <h3>{activeTitle}</h3>
                <p>
                  {active.isGroup
                    ? `${active.participants.length} members`
                    : 'Private conversation'}
                </p>
              </div>
              <span className="header-spacer" />
              {active.isGroup && (
                <button className="group-manage" onClick={manageGroup}>
                  {active.createdBy === user.id ? 'Manage group' : 'Leave group'}
                </button>
              )}
              <span className="secure-label">● Private</span>
            </header>

            <section className="message-area">
              {messages.length === 0 ? (
                <div className="chat-empty">
                  <div className="empty-icon">✳</div>
                  <h3>A fresh start.</h3>
                  <p>Say hello and get the conversation going.</p>
                </div>
              ) : (
                messages.map((message) => (
                  <div
                    key={message.id}
                    className={`message-row ${
                      message.senderId === user.id ? 'mine' : ''
                    }`}
                  >
                    <div className="message-avatar">
                      {initials(message.sender.displayName)}
                    </div>
                    <div className="message-content">
                      <div className="message-meta">
                        <b>
                          {message.senderId === user.id
                            ? 'You'
                            : message.sender.displayName}
                        </b>
                        <time>{formatTime(message.createdAt)}</time>
                        {message.senderId === user.id &&
                          message.readBy?.length > 0 && (
                            <span className="seen-label">Seen</span>
                          )}
                      </div>
                      <div className="bubble">{message.content}</div>
                    </div>
                  </div>
                ))
              )}

              {typingUser && (
                <p className="typing-note">
                  {typingUser.displayName} is typing…
                </p>
              )}
              <div ref={endOfMessagesRef} />
            </section>

            <form className="composer" onSubmit={sendMessage}>
              <input
                value={draft}
                onChange={handleDraftChange}
                onBlur={stopTyping}
                maxLength="4000"
                placeholder="Write a message…"
                aria-label="Write a message"
              />
              <span className="char-count">{draft.length}/4000</span>
              <button disabled={!draft.trim() || busy} aria-label="Send message">
                ↑
              </button>
            </form>
          </>
        ) : (
          <div className="welcome-panel">
            <div className="welcome-art">
              <span>r</span>
              <i />
              <i />
              <i />
            </div>
            <p className="eyebrow">YOUR SPACE TO CONNECT</p>
            <h1>
              Good conversations
              <br />
              start somewhere.
            </h1>
            <p>Choose a chat or find someone new to say hello.</p>
            <button
              className="primary-btn"
              onClick={() => document.querySelector('.search-wrap input')?.focus()}
            >
              Find someone
            </button>
            <div className="welcome-foot">Thoughtful by design. Private by default.</div>
          </div>
        )}

        {notice && (
          <button className="toast" onClick={() => setNotice('')}>
            {notice} <span>×</span>
          </button>
        )}
      </main>
    </div>
  );
}
