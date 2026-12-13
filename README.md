# Inbofy (`inbofy.com`)

Private temporary email web app on real `.com` domains with anonymous Access Code accounts and a Cloudflare Workers + bKash Payment Gateway backend.

## Features

- **Interactive Inbox Composer:** Type any custom alias, roll a random username, or choose from 12 real `.com` domains (6 Free + 6 Pro) before creating an inbox.
- **Anonymous Access Code Accounts:** Crypto-random `INBOFY-xxxxxxxxxx` keys store inbox state and Pro status without requiring an email address or password, with `.txt` backup export and cross-device restore (`Already have an access code?`).
- **Safe Email Reader & OTP Extraction:** Blocks tracking pixels, scripts, and risky HTML automatically; exposes verification codes only inside the opened message with 1-click copy, plus Plain Text and Raw RFC-822 `.eml` views.
- **12 Real `.com` Domains:**
  - **Free (6):** `amyio.com`, `yalfy.com`, `herkno.com`, `swasoft.com`, `bostonmat.com`, `mattiehome.com`
  - **Pro (6):** `tenkno.com`, `knousa.com`, `meousa.com`, `knoatte.com`, `satnettech.com`, `getsatcloud.com`
- **Live bKash PGW Integration (BDT):** Authoritative server-side pricing (`৳99/month`, `৳799/year`) via Cloudflare Worker routes (`/api/bkash/status`, `/api/bkash/create`, `/api/bkash/execute`) with encrypted Cloudflare Worker secrets.
- **Zero Build Step Frontend:** Vanilla HTML, CSS, and ES modules with native `<dialog>` modals, native popover lifespan controls, mobile QR handoff, and responsive desktop/mobile layouts.

## Project Structure

```text
.
├── index.html        # App markup, inbox composer, reader, Pricing & Checkout modals, Access Code modal
├── styles.css        # Full responsive styling & modal/carousel/checkout tokens
├── worker.js         # Cloudflare Worker backend (bKash PGW API proxy + static asset fallback)
├── wrangler.jsonc    # Cloudflare Workers production configuration
├── .assetsignore     # Excludes worker.js, configs, and docs from public static assets
├── .gitignore        # Protects local secret files (.dev.vars, .env*) and build artifacts
├── js/
│   ├── app.js        # App state, Access Code vault, inbox/reader UI, bKash Checkout SDK flow
│   ├── domains.js    # 12 .com domain pool definitions and sample inbox messages
│   ├── qrcode.js     # Zero-dependency SVG QR code generator
│   └── sanitize.js   # Safe HTML email sanitizer + RFC-822 .eml builder
└── README.md
```

## Deploying on Cloudflare Workers

1. **Configure encrypted bKash PGW secrets** (never hardcode credentials in `wrangler.jsonc` or source files):
   ```bash
   npx wrangler secret put BKASH_USERNAME
   npx wrangler secret put BKASH_PASSWORD
   npx wrangler secret put BKASH_APP_KEY
   npx wrangler secret put BKASH_APP_SECRET
   ```
   For local development, place those four keys in a gitignored `.dev.vars` file.

2. **Deploy Worker + Static Assets:**
   ```bash
   npx wrangler deploy
   ```

3. **Verify gateway readiness:**
   ```bash
   curl https://<your-worker-or-domain>/api/bkash/status
   ```

## Connecting Live Incoming Mail (Next Step)

1. Point your 12 `.com` pool domains to **Cloudflare** (keep `inbofy.com` dedicated to the frontend/app).
2. Enable **Cloudflare Email Routing** with a catch-all rule forwarding to a **Cloudflare Email Worker** that parses incoming MIME messages and stores them in **Cloudflare D1 or KV** with a TTL (45m Free / 24h Pro).
3. Point `INBOFY_CONFIG` in `js/domains.js` to your live API endpoints (`mode: 'live'`, `apiBaseUrl`).
