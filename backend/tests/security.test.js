const request = require('supertest');
const jwt = require('jsonwebtoken');

const mock = {
  user: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  block: {
    findFirst: jest.fn(),
    upsert: jest.fn(),
  },
  messageRequest: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
  },
  conversation: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  conversationParticipant: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    deleteMany: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  },
  message: {
    findMany: jest.fn(),
    create: jest.fn(),
  },
  report: {
    create: jest.fn(),
  },
  oAuthAccount: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  $transaction: jest.fn(),
};

jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn(() => mock),
}));

process.env.JWT_SECRET = 'test-secret-with-more-than-32-characters';
process.env.FRONTEND_URL = 'http://localhost:5173';

const { app } = require('../src/index');

function createToken(userId) {
  return jwt.sign(
    { sub: userId },
    process.env.JWT_SECRET,
    {
      expiresIn: '1h',
      issuer: 'relay-api',
      audience: 'relay-web',
    }
  );
}

function authenticatedAs(userId) {
  return `relay_session=${createToken(userId)}`;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Relay API security', () => {
  test('rejects unauthenticated private data requests', async () => {
    const response = await request(app).get('/api/conversations');

    expect(response.status).toBe(401);
  });

  test('validates weak registration passwords', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({
        username: 'sam_user',
        email: 'sam@example.com',
        password: 'short',
      });

    expect(response.status).toBe(400);
    expect(mock.user.create).not.toHaveBeenCalled();
  });

  test('does not create a second request for an accepted conversation', async () => {
    mock.user.findUnique.mockResolvedValue({ id: 'recipient' });
    mock.block.findFirst.mockResolvedValue(null);
    mock.messageRequest.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'accepted-request', status: 'ACCEPTED' });

    const response = await request(app)
      .post('/api/requests')
      .set('Cookie', authenticatedAs('sender'))
      .send({ userId: 'recipient' });

    expect(response.status).toBe(409);
    expect(mock.messageRequest.create).not.toHaveBeenCalled();
  });

  test('only the request recipient can approve a message request', async () => {
    mock.messageRequest.findUnique.mockResolvedValue({
      id: 'req1',
      senderId: 'a',
      recipientId: 'b',
      status: 'PENDING',
    });

    const response = await request(app)
      .post('/api/requests/req1/respond')
      .set('Cookie', authenticatedAs('c'))
      .send({ decision: 'accept' });

    expect(response.status).toBe(404);
    expect(mock.$transaction).not.toHaveBeenCalled();
  });

  test('creates a private conversation only after recipient approval', async () => {
    mock.messageRequest.findUnique.mockResolvedValue({
      id: 'req2',
      senderId: 'a',
      recipientId: 'b',
      status: 'PENDING',
    });
    mock.block.findFirst.mockResolvedValue(null);
    mock.$transaction.mockImplementation(async (callback) =>
      callback({
        conversation: {
          create: jest.fn().mockResolvedValue({ id: 'new-chat' }),
        },
        messageRequest: {
          update: jest.fn().mockResolvedValue({}),
        },
      })
    );

    const response = await request(app)
      .post('/api/requests/req2/respond')
      .set('Cookie', authenticatedAs('b'))
      .send({ decision: 'accept' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ACCEPTED',
      conversationId: 'new-chat',
    });
    expect(mock.$transaction).toHaveBeenCalled();
  });

  test('blocks access to private messages for non-members', async () => {
    mock.conversation.findUnique.mockResolvedValue({ id: 'conv1' });
    mock.conversationParticipant.findUnique.mockResolvedValue(null);

    const response = await request(app)
      .get('/api/conversations/conv1/messages')
      .set('Cookie', authenticatedAs('outsider'));

    expect(response.status).toBe(404);
    expect(mock.message.findMany).not.toHaveBeenCalled();
  });

  test('blocks access to group history after membership removal', async () => {
    mock.conversation.findUnique.mockResolvedValue({
      id: 'group1',
      isGroup: true,
    });
    mock.conversationParticipant.findUnique.mockResolvedValue(null);

    const response = await request(app)
      .get('/api/conversations/group1/messages')
      .set('Cookie', authenticatedAs('removed-member'));

    expect(response.status).toBe(404);
    expect(mock.message.findMany).not.toHaveBeenCalled();
  });

  test('only the group creator can add group members', async () => {
    mock.conversation.findUnique.mockResolvedValue({
      id: 'group1',
      isGroup: true,
      createdBy: 'owner',
    });
    mock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: 'group1',
      userId: 'member',
    });

    const response = await request(app)
      .post('/api/conversations/group1/members')
      .set('Cookie', authenticatedAs('member'))
      .send({ userId: 'new-member' });

    expect(response.status).toBe(403);
    expect(mock.conversationParticipant.upsert).not.toHaveBeenCalled();
  });

  test('prevents messaging when either participant has blocked the other', async () => {
    mock.conversation.findUnique.mockResolvedValue({
      id: 'dm1',
      isGroup: false,
      participants: [
        { userId: 'sender' },
        { userId: 'recipient' },
      ],
    });
    mock.block.findFirst.mockResolvedValue({ id: 'block1' });

    const response = await request(app)
      .post('/api/conversations/dm1/messages')
      .set('Cookie', authenticatedAs('sender'))
      .send({ content: 'hello' });

    expect(response.status).toBe(403);
    expect(mock.message.create).not.toHaveBeenCalled();
  });
});
