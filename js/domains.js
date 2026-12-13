/**
 * Inbofy (inbofy.com) — Domain Pool & Provider Configuration
 *
 * Static prototype uses MODE = 'mock' with realistic local simulation.
 * When your Cloudflare Email Worker + backend API is live, switch MODE to 'live'
 * and set API_BASE_URL to your worker endpoint (e.g. 'https://api.inbofy.com').
 */

export const INBOFY_CONFIG = {
  brandName: 'Inbofy',
  brandDomain: 'inbofy.com',
  mode: 'mock', // 'mock' | 'live'
  apiBaseUrl: 'https://api.inbofy.com', // used when mode === 'live'
  pollIntervalSeconds: 10,
  inboxTtlMinutes: 45,
};

/**
 * Real owned 12-domain .com email pool (kept separate from main frontend inbofy.com).
 * Split into 6 Active Public domains + 6 Reserve Fresh-Rotation domains to resist blocklists.
 */
export const DOMAIN_POOL = [
  // Active Public Pool (6)
  {
    domain: 'amyio.com',
    tier: 'active',
    letters: 5,
    region: 'US-East',
    style: 'Startup',
    latencyMs: 180,
    mxStatus: 'Ready',
  },
  {
    domain: 'yalfy.com',
    tier: 'active',
    letters: 5,
    region: 'EU-West',
    style: 'Modern',
    latencyMs: 195,
    mxStatus: 'Ready',
  },
  {
    domain: 'herkno.com',
    tier: 'active',
    letters: 6,
    region: 'US-East',
    style: 'Short Brand',
    latencyMs: 210,
    mxStatus: 'Ready',
  },
  {
    domain: 'swasoft.com',
    tier: 'active',
    letters: 7,
    region: 'US-West',
    style: 'Software',
    latencyMs: 225,
    mxStatus: 'Ready',
  },
  {
    domain: 'bostonmat.com',
    tier: 'active',
    letters: 9,
    region: 'US-East',
    style: 'Local Business',
    latencyMs: 205,
    mxStatus: 'Ready',
  },
  {
    domain: 'mattiehome.com',
    tier: 'active',
    letters: 10,
    region: 'US-Central',
    style: 'Personal',
    latencyMs: 230,
    mxStatus: 'Ready',
  },

  // Reserve / Warm Rotation Pool (6)
  {
    domain: 'tenkno.com',
    tier: 'reserve',
    letters: 6,
    region: 'US-East',
    style: 'Short Brand',
    latencyMs: 190,
    mxStatus: 'Standby',
  },
  {
    domain: 'knousa.com',
    tier: 'reserve',
    letters: 6,
    region: 'US-East',
    style: 'US Regional',
    latencyMs: 200,
    mxStatus: 'Standby',
  },
  {
    domain: 'meousa.com',
    tier: 'reserve',
    letters: 6,
    region: 'US-West',
    style: 'US Regional',
    latencyMs: 215,
    mxStatus: 'Standby',
  },
  {
    domain: 'knoatte.com',
    tier: 'reserve',
    letters: 7,
    region: 'EU-West',
    style: 'Studio',
    latencyMs: 220,
    mxStatus: 'Standby',
  },
  {
    domain: 'satnettech.com',
    tier: 'reserve',
    letters: 10,
    region: 'US-Central',
    style: 'Tech Corp',
    latencyMs: 240,
    mxStatus: 'Standby',
  },
  {
    domain: 'getsatcloud.com',
    tier: 'reserve',
    letters: 11,
    region: 'US-West',
    style: 'Cloud SaaS',
    latencyMs: 235,
    mxStatus: 'Standby',
  },
];

export const ALIAS_ADJECTIVES = [
  'alex', 'maya', 'liam', 'nora', 'owen', 'claire', 'sam', 'elena',
  'david', 'hannah', 'lucas', 'grace', 'ethan', 'sofia', 'noah', 'emma',
  'leo', 'chloe', 'ryan', 'zoe', 'daniel', 'aria', 'milo', 'ivy',
];

export const ALIAS_SUFFIXES = [
  'k', 'm', 'r', 'dev', 'mail', 'hq', 'io', 'tx', 'ny', 'ux', 'ops', '04', '29', '88', '17', '42',
];

/**
 * Realistic sample incoming emails for static interactive preview.
 * Includes verification OTP codes, HTML templates, and safe sanitization demonstration.
 */
export function buildInitialMessages(address) {
  const now = Date.now();
  return [
    {
      id: 'msg-github-otp',
      fromName: 'GitHub',
      fromEmail: 'noreply@github.com',
      to: address,
      subject: '[GitHub] Please verify your device',
      otp: '849201',
      receivedAt: now - 42 * 1000,
      read: false,
      spf: 'PASS',
      dkim: 'PASS',
      size: '4.2 KB',
      text: `Hey there,\n\nA sign in attempt requires further verification because we did not recognize your device. To complete the sign in, enter the verification code on the unrecognized device.\n\nVerification code: 849201\n\nThis code expires in 15 minutes.\n\nIf you did not attempt to sign in to your account, you can safely ignore this email.\n\nThanks,\nThe GitHub Team`,
      html: `
        <div class="em-wrap">
          <p class="em-eyebrow">GITHUB DEVICE VERIFICATION</p>
          <h2>Confirm your sign-in</h2>
          <p>A sign-in attempt requires further verification because we did not recognize your browser session.</p>
          <div class="em-otp-box">
            <span class="em-otp-label">Verification code</span>
            <strong class="em-otp-code">849201</strong>
          </div>
          <p>Enter this 6-digit code in your browser. It expires automatically in <strong>15 minutes</strong>.</p>
          <p class="em-meta">Requested for <code>${address}</code> &middot; IP 198.51.100.24 &middot; TLS 1.3</p>
        </div>
      `,
    },
    {
      id: 'msg-stripe-confirm',
      fromName: 'Stripe',
      fromEmail: 'notifications@stripe.com',
      to: address,
      subject: 'Confirm your email address for Stripe',
      otp: '472915',
      receivedAt: now - 4 * 60 * 1000,
      read: false,
      spf: 'PASS',
      dkim: 'PASS',
      size: '6.8 KB',
      text: `Welcome to Stripe.\n\nUse security code 472915 to confirm ${address} and finish setting up your account.\n\nNever share this code with anyone. Stripe support will never ask for it.`,
      html: `
        <div class="em-wrap">
          <p class="em-eyebrow">STRIPE ACCOUNT</p>
          <h2>Confirm your email address</h2>
          <p>Use the one-time security code below to verify <code>${address}</code> and complete your signup.</p>
          <div class="em-otp-box">
            <span class="em-otp-label">One-time security code</span>
            <strong class="em-otp-code">472915</strong>
          </div>
          <p>This code expires in 15 minutes. If you didn&rsquo;t request this email, you can safely ignore it.</p>
          <p class="em-meta">Verified sender &middot; Protected view enabled.</p>
        </div>
      `,
    },
    {
      id: 'msg-inbofy-welcome',
      fromName: 'Inbofy',
      fromEmail: 'hello@inbofy.com',
      to: address,
      subject: 'Welcome — your temporary inbox is ready',
      otp: null,
      receivedAt: now - 11 * 60 * 1000,
      read: true,
      spf: 'PASS',
      dkim: 'PASS',
      size: '3.1 KB',
      text: `Your temporary address ${address} is ready.\n\nUse it for signups, confirmation links, receipts, and verification codes while keeping your personal inbox spam-free. Open any email to read it safely, and all messages auto-delete when your timer ends.`,
      html: `
        <div class="em-wrap">
          <p class="em-eyebrow">WELCOME TO INBOFY</p>
          <h2>Inbox ready on ${address.split('@')[1]}</h2>
          <p>Your temporary mailbox is active with zero signup and zero tracking pixels. Use <code>${address}</code> for signups, receipts, links, or verification codes.</p>
          <blockquote>Need more time? Click <strong>+ Extend 15m</strong> anytime, or tap the trash icon to wipe this inbox and start fresh.</blockquote>
          <p class="em-meta">Auto-wipe timer active &middot; Clean .com address.</p>
        </div>
      `,
    },
  ];
}

export const SIMULATED_TEMPLATES = [
  {
    fromName: 'Notion',
    fromEmail: 'notify@mail.notion.so',
    subject: 'Confirm your email for Notion',
    otp: '903418',
    size: '4.5 KB',
    bodyTitle: 'Confirm your Notion sign-in',
    bodyIntro: 'Enter this 6-digit login code inside Notion to finish signing into your workspace.',
    footnote: 'This code expires in 10 minutes. Remote trackers blocked automatically.',
  },
  {
    fromName: 'Linear',
    fromEmail: 'invites@linear.app',
    subject: 'You’re invited to join Acme Workspace',
    otp: null,
    size: '3.6 KB',
    bodyTitle: 'Join Acme Workspace on Linear',
    bodyIntro: 'Alex invited you to collaborate on Product Roadmap and sprint planning inside Acme Workspace. Click accept from your browser session whenever you’re ready.',
    footnote: 'Invitation stays valid for 7 days. No tracking pixels loaded.',
  },
  {
    fromName: 'Discord',
    fromEmail: 'noreply@discord.com',
    subject: 'Verify Email Address for Discord',
    otp: '285740',
    size: '5.1 KB',
    bodyTitle: 'Verify your Discord email',
    bodyIntro: 'Before we activate your account, confirm your email address using the security code below.',
    footnote: 'If you did not create this account, you can safely burn this inbox.',
  },
  {
    fromName: 'Vercel',
    fromEmail: 'billing@vercel.com',
    subject: 'Your receipt from Vercel (#INV-2048)',
    otp: null,
    size: '4.1 KB',
    bodyTitle: 'Payment receipt confirmed',
    bodyIntro: 'Thanks for your order. Your invoice #INV-2048 for $0.00 (Hobby Starter trial) has been recorded and attached to your workspace billing history.',
    footnote: 'Need a copy? Download the .eml file from the toolbar above.',
  },
  {
    fromName: 'OpenAI',
    fromEmail: 'noreply@tm.openai.com',
    subject: 'Your sign-in verification code',
    otp: '531892',
    size: '3.9 KB',
    bodyTitle: 'Verify your sign-in',
    bodyIntro: 'Enter this temporary security code to verify your email address and continue.',
    footnote: 'This code expires in 10 minutes. If you did not request it, you can safely ignore this email.',
    includeXssTest: true,
  },
];
