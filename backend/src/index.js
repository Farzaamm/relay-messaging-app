require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const argon2 = require('argon2');
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');
const passport = require('passport');
const { Server } = require('socket.io');

const prisma = new PrismaClient();
const app = express();
const server = http.createServer(app);
const origin = process.env.FRONTEND_URL || 'http://localhost:5173';
const io = new Server(server, {
  cors: {
    origin,
    credentials: true,
  },
});

app.set('io', io);
app.use(helmet());
app.use(cors({ origin, credentials: true }));
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use(passport.initialize());
app.use(
  '/api/auth',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
  maxAge: 7 * 86400000,
};

const safeUser = {
  id: true,
  username: true,
  email: true,
  displayName: true,
  bio: true,
  avatarUrl: true,
  createdAt: true,
};

function issueSession(res, userId) {
  const token = jwt.sign(
    { sub: userId },
    process.env.JWT_SECRET,
    {
      expiresIn: '7d',
      issuer: 'relay-api',
      audience: 'relay-web',
    }
  );

  res.cookie('relay_session', token, cookieOptions);
}

function auth(req, res, next) {
  try {
    const authorization = req.headers.authorization || '';
    const token = req.cookies.relay_session || authorization.replace(/^Bearer /, '');
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: 'relay-api',
      audience: 'relay-web',
    });

    req.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: 'Authentication required' });
  }
}

const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

async function blockedEither(firstUserId, secondUserId) {
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: firstUserId, blockedId: secondUserId },
        { blockerId: secondUserId, blockedId: firstUserId },
      ],
    },
  });

  return Boolean(block);
}

function findMembership(conversationId, userId) {
  return prisma.conversationParticipant.findUnique({
    where: {
      conversationId_userId: {
        conversationId,
        userId,
      },
    },
  });
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
  };
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Email/password authentication. Passwords are Argon2id hashes.
app.post(
  '/api/auth/register',
  asyncRoute(async (req, res) => {
    const schema = z.object({
      username: z.string().regex(/^[a-zA-Z0-9_]{3,24}$/),
      email: z.string().email().max(254),
      password: z.string().min(10).max(128),
      displayName: z.string().trim().min(1).max(50).optional(),
    });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Check your username, email and password (10 characters minimum).',
      });
    }

    const data = parsed.data;
    const email = data.email.toLowerCase();
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { username: { equals: data.username, mode: 'insensitive' } },
          { email },
        ],
      },
    });

    if (existingUser) {
      return res.status(409).json({ error: 'Username or email is already in use.' });
    }

    const passwordHash = await argon2.hash(data.password);
    const user = await prisma.user.create({
      data: {
        username: data.username,
        email,
        passwordHash,
        displayName: data.displayName || data.username,
      },
      select: safeUser,
    });

    issueSession(res, user.id);
    return res.status(201).json({ user });
  })
);

app.post(
  '/api/auth/login',
  asyncRoute(async (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: 'Enter a valid email and password.' });
    }

    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
    });

    if (!user?.passwordHash || !(await argon2.verify(user.passwordHash, parsed.data.password))) {
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }

    issueSession(res, user.id);
    return res.json({ user: publicUser(user) });
  })
);

app.get(
  '/api/auth/me',
  auth,
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: safeUser,
    });

    if (!user) {
      return res.status(401).json({ error: 'Account not found' });
    }

    return res.json({ user });
  })
);

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('relay_session', { ...cookieOptions, maxAge: undefined });
  res.status(204).end();
});

// OAuth providers are enabled only when credentials are configured.
const oauth = require('./oauth')(passport, prisma, issueSession);
app.use('/api/auth/oauth', oauth.router);

app.get(
  '/api/users/search',
  auth,
  asyncRoute(async (req, res) => {
    const query = String(req.query.q || '').trim().replace(/^@/, '');

    if (query.length < 2) {
      return res.json([]);
    }

    const users = await prisma.user.findMany({
      where: {
        id: { not: req.userId },
        OR: [
          { username: { contains: query, mode: 'insensitive' } },
          { displayName: { contains: query, mode: 'insensitive' } },
        ],
      },
      select: safeUser,
      take: 12,
    });

    const visibleUsers = [];

    for (const user of users) {
      if (!(await blockedEither(req.userId, user.id))) {
        visibleUsers.push(publicUser(user));
      }
    }

    return res.json(visibleUsers);
  })
);

app.get(
  '/api/users/:username',
  auth,
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { username: req.params.username },
      select: {
        id: true,
        username: true,
        displayName: true,
        bio: true,
        avatarUrl: true,
        createdAt: true,
      },
    });

    if (!user || (await blockedEither(req.userId, user.id))) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.json(user);
  })
);

app.patch(
  '/api/users/me',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({
      displayName: z.string().trim().min(1).max(50),
      bio: z.string().max(280).optional(),
      avatarUrl: z.union([z.string().url().max(500), z.literal('')]).optional(),
    });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid profile details' });
    }

    const user = await prisma.user.update({
      where: { id: req.userId },
      data: {
        ...parsed.data,
        avatarUrl: parsed.data.avatarUrl || null,
      },
      select: safeUser,
    });

    return res.json(user);
  })
);

app.post(
  '/api/users/:id/block',
  auth,
  asyncRoute(async (req, res) => {
    const blockedUserId = req.params.id;

    if (blockedUserId === req.userId) {
      return res.status(400).json({ error: 'You cannot block yourself' });
    }

    const blockedUser = await prisma.user.findUnique({
      where: { id: blockedUserId },
      select: { id: true },
    });

    if (!blockedUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    await prisma.block.upsert({
      where: {
        blockerId_blockedId: {
          blockerId: req.userId,
          blockedId: blockedUserId,
        },
      },
      create: {
        blockerId: req.userId,
        blockedId: blockedUserId,
      },
      update: {},
    });

    await prisma.messageRequest.updateMany({
      where: {
        OR: [
          { senderId: req.userId, recipientId: blockedUserId },
          { senderId: blockedUserId, recipientId: req.userId },
        ],
        status: 'PENDING',
      },
      data: { status: 'DECLINED' },
    });

    return res.status(204).end();
  })
);

app.post(
  '/api/users/:id/report',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({ reason: z.string().trim().min(5).max(1000) });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success || req.params.id === req.userId) {
      return res.status(400).json({ error: 'Please provide a valid report reason' });
    }

    const reportedUser = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });

    if (!reportedUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    await prisma.report.create({
      data: {
        reporterId: req.userId,
        reportedId: reportedUser.id,
        reason: parsed.data.reason,
      },
    });

    return res.status(201).json({ ok: true });
  })
);

// A private conversation is created only after the recipient accepts a request.
app.get(
  '/api/requests',
  auth,
  asyncRoute(async (req, res) => {
    const requests = await prisma.messageRequest.findMany({
      where: {
        recipientId: req.userId,
        status: 'PENDING',
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatarUrl: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.json(requests);
  })
);

app.post(
  '/api/requests',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({ userId: z.string().min(1) });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success || parsed.data.userId === req.userId) {
      return res.status(400).json({ error: 'Invalid recipient' });
    }

    const recipient = await prisma.user.findUnique({
      where: { id: parsed.data.userId },
    });

    if (!recipient) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (await blockedEither(req.userId, recipient.id)) {
      return res.status(403).json({ error: 'Messaging is unavailable' });
    }

    const requestParticipants = {
      OR: [
        { senderId: req.userId, recipientId: recipient.id },
        { senderId: recipient.id, recipientId: req.userId },
      ],
    };
    const existingRequest = await prisma.messageRequest.findFirst({
      where: {
        ...requestParticipants,
        status: 'PENDING',
      },
    });

    if (existingRequest) {
      return res.status(409).json({ error: 'A request is already pending' });
    }

    const acceptedRequest = await prisma.messageRequest.findFirst({
      where: {
        ...requestParticipants,
        status: 'ACCEPTED',
      },
    });

    if (acceptedRequest) {
      return res.status(409).json({
        error: 'A private conversation already exists with this user',
      });
    }

    const request = await prisma.messageRequest.create({
      data: {
        senderId: req.userId,
        recipientId: recipient.id,
      },
      include: {
        recipient: {
          select: { id: true, username: true, displayName: true },
        },
      },
    });

    return res.status(201).json(request);
  })
);

app.post(
  '/api/requests/:id/respond',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({ decision: z.enum(['accept', 'decline']) });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid decision' });
    }

    const request = await prisma.messageRequest.findUnique({
      where: { id: req.params.id },
    });

    if (
      !request ||
      request.recipientId !== req.userId ||
      request.status !== 'PENDING'
    ) {
      return res.status(404).json({ error: 'Request not found' });
    }

    if (await blockedEither(request.senderId, request.recipientId)) {
      return res.status(403).json({ error: 'Request unavailable' });
    }

    if (parsed.data.decision === 'decline') {
      await prisma.messageRequest.update({
        where: { id: request.id },
        data: { status: 'DECLINED' },
      });

      return res.json({ status: 'DECLINED' });
    }

    const conversation = await prisma.$transaction(async (transaction) => {
      const createdConversation = await transaction.conversation.create({
        data: {
          createdBy: request.senderId,
          participants: {
            create: [
              { userId: request.senderId },
              { userId: request.recipientId },
            ],
          },
        },
      });

      await transaction.messageRequest.update({
        where: { id: request.id },
        data: {
          status: 'ACCEPTED',
          conversationId: createdConversation.id,
        },
      });

      return createdConversation;
    });

    return res.json({
      status: 'ACCEPTED',
      conversationId: conversation.id,
    });
  })
);

app.get(
  '/api/conversations',
  auth,
  asyncRoute(async (req, res) => {
    const memberships = await prisma.conversationParticipant.findMany({
      where: { userId: req.userId },
      include: {
        conversation: {
          include: {
            participants: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    displayName: true,
                    avatarUrl: true,
                  },
                },
              },
            },
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: {
                sender: {
                  select: { id: true, displayName: true, username: true },
                },
              },
            },
          },
        },
      },
    });

    const conversations = memberships.map((membership) => ({
      id: membership.conversation.id,
      isGroup: membership.conversation.isGroup,
      name: membership.conversation.name,
      createdBy: membership.conversation.createdBy,
      participants: membership.conversation.participants.map((participant) =>
        publicUser(participant.user)
      ),
      lastMessage: membership.conversation.messages[0] || null,
      lastReadAt: membership.lastReadAt,
    }));

    conversations.sort(
      (first, second) =>
        new Date(second.lastMessage?.createdAt || 0) -
        new Date(first.lastMessage?.createdAt || 0)
    );

    return res.json(conversations);
  })
);

app.post(
  '/api/conversations/groups',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(60),
      memberIds: z.array(z.string()).max(30),
    });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid group details' });
    }

    const memberIds = [...new Set([req.userId, ...parsed.data.memberIds])];

    if (memberIds.length < 3) {
      return res.status(400).json({ error: 'Add at least two other members' });
    }

    const existingUsers = await prisma.user.findMany({
      where: { id: { in: memberIds } },
      select: { id: true },
    });

    if (existingUsers.length !== memberIds.length) {
      return res.status(404).json({ error: 'One or more group members were not found' });
    }

    for (const userId of memberIds) {
      if (userId !== req.userId && (await blockedEither(req.userId, userId))) {
        return res.status(403).json({ error: 'A selected member is unavailable' });
      }
    }

    const conversation = await prisma.conversation.create({
      data: {
        isGroup: true,
        name: parsed.data.name,
        createdBy: req.userId,
        participants: {
          create: memberIds.map((userId) => ({ userId })),
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
                avatarUrl: true,
              },
            },
          },
        },
      },
    });

    return res.status(201).json(conversation);
  })
);

app.post(
  '/api/conversations/:id/members',
  auth,
  asyncRoute(async (req, res) => {
    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
    });

    if (
      !conversation ||
      !conversation.isGroup ||
      !(await findMembership(conversation.id, req.userId))
    ) {
      return res.status(404).json({ error: 'Group not found' });
    }

    if (conversation.createdBy !== req.userId) {
      return res.status(403).json({
        error: 'Only the group creator can manage members',
      });
    }

    const schema = z.object({ userId: z.string().min(1) });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success || parsed.data.userId === req.userId) {
      return res.status(400).json({ error: 'Invalid member' });
    }

    const newMember = await prisma.user.findUnique({
      where: { id: parsed.data.userId },
      select: { id: true },
    });

    if (!newMember) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (await blockedEither(req.userId, newMember.id)) {
      return res.status(403).json({ error: 'Member unavailable' });
    }

    await prisma.conversationParticipant.upsert({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: newMember.id,
        },
      },
      create: {
        conversationId: conversation.id,
        userId: newMember.id,
      },
      update: {},
    });

    return res.status(204).end();
  })
);

app.delete(
  '/api/conversations/:id/members/:userId',
  auth,
  asyncRoute(async (req, res) => {
    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
    });

    if (
      !conversation ||
      !conversation.isGroup ||
      !(await findMembership(conversation.id, req.userId))
    ) {
      return res.status(404).json({ error: 'Group not found' });
    }

    const isCreator = conversation.createdBy === req.userId;
    const isRemovingSelf = req.params.userId === req.userId;

    if (!isCreator && !isRemovingSelf) {
      return res.status(403).json({ error: 'Not allowed' });
    }

    await prisma.conversationParticipant.deleteMany({
      where: {
        conversationId: conversation.id,
        userId: req.params.userId,
      },
    });

    return res.status(204).end();
  })
);

app.delete(
  '/api/conversations/:id/leave',
  auth,
  asyncRoute(async (req, res) => {
    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
    });

    if (
      !conversation ||
      !conversation.isGroup ||
      !(await findMembership(conversation.id, req.userId))
    ) {
      return res.status(404).json({ error: 'Group not found' });
    }

    await prisma.conversationParticipant.delete({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: req.userId,
        },
      },
    });

    return res.status(204).end();
  })
);

app.get(
  '/api/conversations/:id/messages',
  auth,
  asyncRoute(async (req, res) => {
    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
    });

    if (!conversation || !(await findMembership(conversation.id, req.userId))) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const messages = await prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatarUrl: true,
          },
        },
      },
    });

    const readers = await prisma.conversationParticipant.findMany({
      where: {
        conversationId: conversation.id,
        userId: { not: req.userId },
      },
      select: { userId: true, lastReadAt: true },
    });

    const messagesWithReceipts = messages.map((message) => ({
      ...message,
      readBy: readers
        .filter((reader) => reader.lastReadAt >= message.createdAt)
        .map((reader) => reader.userId),
    }));

    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: req.userId,
        },
      },
      data: { lastReadAt: new Date() },
    });

    return res.json(messagesWithReceipts);
  })
);

app.post(
  '/api/conversations/:id/messages',
  auth,
  asyncRoute(async (req, res) => {
    const schema = z.object({
      content: z.string().trim().min(1).max(4000),
    });
    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Message must contain 1–4000 characters',
      });
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
      include: { participants: true },
    });

    const isMember = conversation?.participants.some(
      (participant) => participant.userId === req.userId
    );

    if (!conversation || !isMember) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!conversation.isGroup) {
      const otherParticipant = conversation.participants.find(
        (participant) => participant.userId !== req.userId
      );

      if (
        !otherParticipant ||
        (await blockedEither(req.userId, otherParticipant.userId))
      ) {
        return res.status(403).json({ error: 'Messaging is unavailable' });
      }
    }

    const message = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: req.userId,
        content: parsed.data.content,
      },
      include: {
        sender: {
          select: {
            id: true,
            username: true,
            displayName: true,
            avatarUrl: true,
          },
        },
      },
    });

    io.to(`conversation:${conversation.id}`).emit('message:new', message);
    return res.status(201).json(message);
  })
);

app.post(
  '/api/conversations/:id/read',
  auth,
  asyncRoute(async (req, res) => {
    const membership = await findMembership(req.params.id, req.userId);

    if (!membership) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const readAt = new Date();

    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: req.params.id,
          userId: req.userId,
        },
      },
      data: { lastReadAt: readAt },
    });

    io.to(`conversation:${req.params.id}`).emit('receipt:read', {
      userId: req.userId,
      readAt,
    });

    return res.json({ readAt });
  })
);

// Socket connections use the same signed session as REST requests.
io.use(async (socket, next) => {
  try {
    const cookie = socket.handshake.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('relay_session='));
    const token = cookie?.slice('relay_session='.length);
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      issuer: 'relay-api',
      audience: 'relay-web',
    });
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, displayName: true },
    });

    if (!user) {
      return next(new Error('Unauthorized'));
    }

    socket.userId = user.id;
    socket.displayName = user.displayName;
    return next();
  } catch {
    return next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.on('conversation:join', async (conversationId) => {
    if (typeof conversationId !== 'string') return;

    if (await findMembership(conversationId, socket.userId)) {
      socket.join(`conversation:${conversationId}`);
    }
  });

  socket.on('conversation:leave', (conversationId) => {
    if (typeof conversationId === 'string') {
      socket.leave(`conversation:${conversationId}`);
    }
  });

  socket.on('typing', async (event = {}) => {
    const { conversationId, typing } = event;

    if (typeof conversationId !== 'string') return;
    if (!(await findMembership(conversationId, socket.userId))) return;

    socket.to(`conversation:${conversationId}`).emit('typing', {
      conversationId,
      userId: socket.userId,
      displayName: socket.displayName,
      typing: Boolean(typing),
    });
  });
});

app.use((error, req, res, next) => {
  if (error.code === 'P2002') {
    return res.status(409).json({ error: 'That value is already in use' });
  }

  console.error(error);
  return res.status(500).json({
    error: 'An unexpected server error occurred',
  });
});

if (require.main === module) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }

  const port = process.env.PORT || 3001;
  server.listen(port, () => {
    console.log(`Relay API listening on ${port}`);
  });
}

module.exports = { app, server, io, prisma };
