const express = require('express');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const GitHubStrategy = require('passport-github2').Strategy;
const AppleStrategy = require('passport-apple');

module.exports = function configureOAuth(passport, prisma, issueSession) {
  const router = express.Router();
  const apiUrl = process.env.API_URL || 'http://localhost:3001';
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';

  function createProviderHandler(provider) {
    return async (_accessToken, _refreshToken, profile, done) => {
      try {
        const providerAccountId = String(profile.id);
        const existingAccount = await prisma.oAuthAccount.findUnique({
          where: {
            provider_providerAccountId: {
              provider,
              providerAccountId,
            },
          },
          include: { user: true },
        });

        if (existingAccount) {
          return done(null, existingAccount.user);
        }

        const email = (
          profile.emails?.[0]?.value ||
          `${provider}.${providerAccountId}@oauth.invalid`
        ).toLowerCase();

        let user = await prisma.user.findUnique({ where: { email } });

        if (!user) {
          const baseUsername = (
            profile.username ||
            profile.displayName ||
            `${provider}_${providerAccountId}`
          )
            .toLowerCase()
            .replace(/[^a-z0-9_]/g, '')
            .slice(0, 18) || `${provider}_user`;

          let username = baseUsername;
          let suffix = 1;

          while (await prisma.user.findUnique({ where: { username } })) {
            username = `${baseUsername.slice(0, 24 - String(suffix).length)}${suffix}`;
            suffix += 1;
          }

          user = await prisma.user.create({
            data: {
              email,
              username,
              displayName: profile.displayName || username,
              avatarUrl: profile.photos?.[0]?.value || null,
            },
          });
        }

        await prisma.oAuthAccount.create({
          data: {
            provider,
            providerAccountId,
            userId: user.id,
          },
        });

        return done(null, user);
      } catch (error) {
        return done(error);
      }
    };
  }

  function completeLogin(req, res) {
    issueSession(res, req.user.id);
    res.redirect(frontendUrl);
  }

  function failedLoginUrl() {
    return `${frontendUrl}/login?oauth=failed`;
  }

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    passport.use(
      'google',
      new GoogleStrategy(
        {
          clientID: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          callbackURL: `${apiUrl}/api/auth/oauth/google/callback`,
        },
        createProviderHandler('google')
      )
    );

    router.get(
      '/google',
      passport.authenticate('google', {
        scope: ['profile', 'email'],
        session: false,
      })
    );
    router.get(
      '/google/callback',
      passport.authenticate('google', {
        session: false,
        failureRedirect: failedLoginUrl(),
      }),
      completeLogin
    );
  }

  if (process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) {
    passport.use(
      'github',
      new GitHubStrategy(
        {
          clientID: process.env.GITHUB_CLIENT_ID,
          clientSecret: process.env.GITHUB_CLIENT_SECRET,
          callbackURL: `${apiUrl}/api/auth/oauth/github/callback`,
          scope: ['user:email'],
        },
        createProviderHandler('github')
      )
    );

    router.get(
      '/github',
      passport.authenticate('github', { session: false })
    );
    router.get(
      '/github/callback',
      passport.authenticate('github', {
        session: false,
        failureRedirect: failedLoginUrl(),
      }),
      completeLogin
    );
  }

  if (
    process.env.APPLE_CLIENT_ID &&
    process.env.APPLE_TEAM_ID &&
    process.env.APPLE_KEY_ID &&
    process.env.APPLE_PRIVATE_KEY
  ) {
    passport.use(
      'apple',
      new AppleStrategy(
        {
          clientID: process.env.APPLE_CLIENT_ID,
          teamID: process.env.APPLE_TEAM_ID,
          keyID: process.env.APPLE_KEY_ID,
          privateKey: process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
          callbackURL: `${apiUrl}/api/auth/oauth/apple/callback`,
          passReqToCallback: false,
        },
        createProviderHandler('apple')
      )
    );

    router.get(
      '/apple',
      passport.authenticate('apple', { session: false })
    );
    router.post(
      '/apple/callback',
      passport.authenticate('apple', {
        session: false,
        failureRedirect: failedLoginUrl(),
      }),
      completeLogin
    );
  }

  router.get('/providers', (req, res) => {
    res.json({
      google: Boolean(process.env.GOOGLE_CLIENT_ID),
      github: Boolean(process.env.GITHUB_CLIENT_ID),
      apple: Boolean(process.env.APPLE_CLIENT_ID),
    });
  });

  return { router };
};
