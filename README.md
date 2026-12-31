# ☕ Cocoa Digest

A personal research agent for [Fly.io Hack-mas](https://fly.io). It lives on a Fly.io Sprite, reads the sources you care about every day, and brews a short, themed digest. You can ask it follow-up questions.

**Live demo:** https://cocoa-digest-cau22.sprites.app

## How it works

1. A scheduler on the Sprite runs once a day. It also catches up after the Sprite wakes from sleep.
2. It fetches Hacker News (front page and Show HN), plus RSS feeds from Lobsters, arXiv, Hugging Face, Simon Willison and Ars Technica (see `config.json`), with a cap per source so no site dominates.
3. It drops items it has already shown, using SQLite.
4. Pass 1: an LLM picks the 12 most interesting items. The agent then fetches each article's text. Pass 2: the LLM writes a headline, a Naughty or Nice verdict with a hype meter per item, and a "Try this today" idea, using only the fetched text.
5. It serves the result as a web page, keeps history, and offers an "Ask the digest" box.
6. Audio: a "Listen" button reads the digest aloud with Deepgram text-to-speech (cached per digest).
7. Email: the digest can be emailed each morning through Resend.
8. Memory: links the owner opens and questions the owner asks tilt the next digest toward their taste.
9. Owner settings at `/admin` (topics, extra feeds, email) behind a token.

## Sprites connector

The agent never holds an API key. All model calls go to the Sprites gateway:

```
http://sprite.internal/v1/gateway/openrouter/<connection_id>/v1/chat/completions
```

An OpenRouter connector in the Fly.io org stores the key. An access policy decides which Sprites may use it. Set `GATEWAY_URL` to point at your own connection (see `lib/llm.js`).

If a free model is rate-limited, the agent tries the next model in `config.json`. If every model fails, it shows a plain list.

## Run it

Needs Node 22.5 or newer (uses the built-in `node:sqlite`). No dependencies.

```sh
node server.js          # web UI on :3000 (set PORT to change)
node digest-cli.js      # build one digest and exit
```

On a Sprite:

```sh
sprite-env services create web --cmd env --args PORT=8080,node,server.js \
  --dir /home/sprite/cocoa-digest --http-port 8080
```

## Connectors used

| Connector | Used for | Config key |
| --- | --- | --- |
| OpenRouter | Picking and writing the digest, answering questions | `connectors.openrouter` |
| Deepgram | Text-to-speech audio | `connectors.deepgram` |
| Resend | Daily email | `connectors.resend` |

Leave an ID empty and that feature switches off. Connector IDs are not secrets. The keys stay in the gateway.

## Safety on a public URL

- Owner actions (settings, memory, email) need the token in `data/admin_token`, sent as an HttpOnly, SameSite=Strict cookie.
- Every outgoing fetch (feeds and article text) refuses private, loopback and internal addresses, and re-checks each redirect.

- "Brew" has a 10 minute cooldown.
- "Ask" is limited to 20 questions an hour for the whole app, and 500 characters per question.
- All fetched text is HTML-escaped, and links must be http(s).

Built during Hack-mas.
