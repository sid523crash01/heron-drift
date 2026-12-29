# Heron Drift

A 3D flying and fighting game with email accounts, a live shared sky and 1v1 duels.
It runs on one Cloudflare Worker, which serves the game, stores accounts and connects players.

## Put it online from a computer

1. Make a free account at https://dash.cloudflare.com/sign-up
2. Install Node.js 22 or newer from https://nodejs.org
3. Open a terminal in this folder and run:

```
npm install
npx wrangler login
npx wrangler deploy
```

The last command prints your address, ending in `workers.dev`. Send that link to players.

## Or put it online from GitHub

1. Put these files in a GitHub repository, keeping the folders as they are.
2. In the Cloudflare dashboard open Workers & Pages, choose Create application, then Import a repository.
3. Pick the repository, keep the name `heron-drift`, and choose Save and Deploy.

Every later change you push goes live by itself.

## Sign-in codes by email

Players sign in with a 6-digit code sent to their email, so there is no password to forget.
Until a mail account is connected, the game falls back to an email and a password.

Easiest: Brevo (free, 300 emails a day, no domain needed).

1. Make an account at https://www.brevo.com and confirm your email address. That address becomes the sender.
2. Under Settings, SMTP & API, API keys, create an API key.
3. In Cloudflare open Workers & Pages, heron-drift, Settings, Variables and Secrets. Add `BREVO_API_KEY` as a Secret, then choose Deploy.

Or connect a Gmail account that offers app passwords (free, no domain needed, a separate account for the game is best):

1. Turn on 2-Step Verification for that Google account.
2. Create an app password at https://myaccount.google.com/apppasswords
3. In Cloudflare open Workers & Pages, heron-drift, Settings, Variables and Secrets. Add two entries of type Secret:
   `GMAIL_USER` (the full Gmail address) and `GMAIL_APP_PASSWORD` (the 16 letters), then choose Deploy.

If you own a domain, `RESEND_API_KEY` and `MAIL_FROM` for https://resend.com work instead.
Never put these values in a file here. Changing the Google password cancels app passwords, so make a new one after that.

## What is stored

Email, sign-in sessions, short-lived scrambled codes and game progress. Accounts made before codes were on also have a salted password hash until their first code sign-in. Players can delete their account
in the menu. If you open the game to the public, add your own privacy notice and contact address.

## Files

- `src/index.js` server: accounts, saves and the live connection
- `src/mail.js` sends the codes
- `public/index.html` the game
- `public/online.js` sign-in screen and the browser side of the live connection
- `public/three.min.js` three.js r160, MIT license
- `wrangler.jsonc` hosting settings
