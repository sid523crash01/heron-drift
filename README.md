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

## Check email addresses (recommended)

At first, people sign up with an email and a password, and the address is not checked.
There is also no way to reset a forgotten password. To send 6-digit codes for both:

1. Make an account at https://resend.com, add a domain you own, and create an API key.
2. Run these two commands and paste each value when asked:

```
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put MAIL_FROM
```

`MAIL_FROM` is the sender, such as `Heron Drift <play@yourdomain.com>`.

Accounts made before this keep working without a code. Never put the API key in a file here.

## What is stored

Email, a salted password hash, sign-in sessions and game progress. Players can delete their account
in the menu. If you open the game to the public, add your own privacy notice and contact address.

## Files

- `src/index.js` server: accounts, saves and the live connection
- `public/index.html` the game
- `public/online.js` sign-in screen and the browser side of the live connection
- `public/three.min.js` three.js r160, MIT license
- `wrangler.jsonc` hosting settings
