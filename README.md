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

## Forgotten passwords

Every account gets a backup code, shown once at sign-up. With it a player can set a new password from
"Forgot password". A signed-in player can make a new code in the menu. No email service is needed.
Without the password and the code, an account cannot be recovered.

## What is stored

Email, a salted hash of the password and of the backup code, sign-in sessions and game progress. Players can delete their account
in the menu. If you open the game to the public, add your own privacy notice and contact address.

## Files

- `src/index.js` server: accounts, saves and the live connection
- `public/index.html` the game
- `public/online.js` sign-in screen and the browser side of the live connection
- `public/three.min.js` three.js r160, MIT license
- `public/fx/effekseer.*` Effekseer 1.80 for the web, MIT license. The `.efk` effects and textures were made for this game
- `public/fx/jolt.*` Jolt Physics 1.1 for JavaScript, MIT license
- `public/fx/kit.js`, `nav.wasm` N8AO (CC0), three-mesh-bvh, howler.js, recast-navigation-js (MIT)
- `public/fx/light_*.bin`, `nav_*.bin`, `sfx.*` baked light, walking maps and sounds made for this game
- Notices: `public/fx/LICENSES.txt`
- `wrangler.jsonc` hosting settings
