# Horizon Rush Multiplayer — K210209 Studios

A 4-player multiplayer service and game client integration for the existing Horizon Rush HTML game. It adds:

- **Infinite Survival** — last player alive wins.
- **Random Distance Race** — server chooses one finish distance between 1,000 m and 3,000 m for the room.
- Public matchmaking and private 6-character room codes.
- Supabase access-token authentication; no separate multiplayer passwords.
- WebSocket heartbeat, server-side room membership, race status and winner decisions.

## Project layout

```text
client/
  Horizon-Rush-night-music.html  Existing game with multiplayer entry point/hooks
  config.js                     Browser configuration (edit this)
  multiplayer.js                Multiplayer lobby, WebSocket client and leaderboard
server/
  index.js                      Render HTTP + WebSocket service and Supabase JWT auth
  rooms.js                      Matchmaking, private rooms and race state
 tests/
  rooms.test.js                 Room and game-mode tests
.env.example
render.yaml
package.json
```

## 1. Configure Supabase

Use the **same Supabase project** as your K210209 Studios website authentication. In `client/config.js`, set:

- `supabaseUrl` to your project URL.
- `supabaseAnonKey` to the project's public anon/publishable key (never put a service-role key here).
- `serverUrl` to `wss://YOUR-RENDER-SERVICE.onrender.com/ws` after Render creates the service.

The browser client uses Supabase's persisted session on the same website origin. If your existing site uses a custom auth storage key or a different Supabase client instance, adapt the `token()` function in `client/multiplayer.js` to read the current signed-in session from your existing site auth client. Do not add a second sign-in flow.

## 2. Deploy multiplayer server to Render

1. Push this folder's contents to GitHub. You can put it in a repository root or a dedicated repository; keep the project structure intact.
2. In Render, create **New → Web Service** and connect the repository.
3. Root Directory: the folder containing this `package.json` (leave blank if at repository root).
4. Build Command: `npm install`
5. Start Command: `npm start`
6. Add environment variables:
   - `SUPABASE_URL` — same project URL as above.
   - `ALLOWED_ORIGINS` — exact origins where the game is served, comma-separated. The default is `https://k210209-studios.online,https://www.k210209-studios.online`.
   - `MAX_PLAYERS_PER_ROOM=4`
7. Deploy. Check `https://YOUR-RENDER-SERVICE.onrender.com/health`. It should return JSON with `ok:true`.
8. Put the Render WebSocket URL in `client/config.js` and push the updated files to GitHub.

`render.yaml` is included as a deployment blueprint, but set the secret `SUPABASE_URL` in Render manually.

## 3. Put game files in GitHub

Publish `client/Horizon-Rush-night-music.html`, `client/config.js`, and `client/multiplayer.js` together in the same directory (for example `beta/`). Keep `night.mp3` beside the game HTML if the game uses that audio file. The relative script and music paths depend on these files remaining together.

If the current game is deployed in a website that already has Supabase initialized, make sure the public anon key in `config.js` is for the same project and session storage. No service-role key belongs in browser code.

## 4. Test checklist

- Open `/health` on Render.
- Sign into the website in two separate browser sessions/devices.
- Open the game, choose Multiplayer → public mode on both devices.
- Confirm both appear in the room, then press Start race.
- For private play, create a private room on one device and join its displayed code on another.
- Test elimination in Survival and finish distance in Distance Race.

## Important current implementation boundaries

This package is a working first multiplayer foundation, not a guarantee of production deployment before it is configured and tested against your actual Supabase and Render accounts. You must supply the Supabase public key and Render URL, deploy it, and test with real signed-in accounts.

The multiplayer service synchronizes room membership, player progress/state, eliminations and winners. The original game still generates its parkour obstacles locally; the server currently sends a shared random seed but the original procedural generator has not yet been converted to deterministic seeded generation. Therefore the random-distance mode has a common finish target, but **the obstacle-by-obstacle map is not yet guaranteed identical on every device**. The leaderboard is live; other players are represented in the compact leaderboard rather than rendered as full animated character sprites in the game world. These are the next game-engine integration steps before describing the feature as fully synchronized multiplayer.

Render free instances may sleep when idle and take time to wake. That can delay the first connection after inactivity. Do not use a paid plan unless you choose to.
