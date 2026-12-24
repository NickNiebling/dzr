# Identity, membership and Discord roles

[Architecture index](README.md) · Parent: [overview](overview.md) · Related: [security](security.md), [data](data.md)

## Joining lifecycle: what must a new member complete?

Purpose: distinguish the public onboarding session from a website login session. These states are journey milestones, not the stored `status` enum.

![Architecture diagram](generated/identity-membership-1.svg)

<details>
<summary>Editable Mermaid source</summary>

```mermaid
---
config:
  themeCSS: |
    .edgeLabel, .edgeLabel p { font-size: 12px !important; }
  theme: base
  themeVariables:
    primaryColor: '#eff6ff'
    primaryTextColor: '#1f2328'
    primaryBorderColor: '#1d4ed8'
    lineColor: '#1d4ed8'
---
stateDiagram-v2
    state "⚙️ Onboarding session" as Session
    state "⚙️ Discord linked" as DiscordLinked
    state "⚙️ Payment covered" as Paid
    state "⚙️ Complete" as Complete
    state "⚙️ Session unavailable" as Unavailable
    [*] --> Session: Open join flow
    Session --> DiscordLinked: Discord OAuth callback
    DiscordLinked --> Paid: Payment, gift or existing coverage
    Paid --> Complete: Save Zwift ID and attempt role sync
    Complete --> [*]
    Session --> Unavailable: Cookie or record expires
    DiscordLinked --> Unavailable: Cookie or record expires
    Paid --> Unavailable: Cookie or record expires
    Unavailable --> Session: Start a new session
```

</details>

`/join` currently follows **Discord → payment → Zwift ID**. The [Discord callback](../../app/api/onboarding/discord/callback/route.ts) redirects to `/join/payment`; the [payment page](../../app/join/payment/page.tsx) sends successful payments to `/join/zwift-id`. The Zwift-ID API rejects submissions without payment coverage; already-paid members do not need to pay again. [Session helpers](../../app/api/onboarding/_lib/session.ts) store a 24-hour `onboarding_sessions` document and an HMAC-signed, HTTP-only cookie. Expiry checks reject the session; the diagram does not claim a worker writes the stored `expired` status or deletes the document.

[Discord start](../../app/api/onboarding/discord/start/route.ts) requests `identify email guilds.join`. The [callback](../../app/api/onboarding/discord/callback/route.ts) verifies stored OAuth state, resolves the Discord identity and optionally joins the guild using `DISCORD_ONBOARDING_BOT_TOKEN`. A skipped or failed guild join does not stop the recorded Discord-link step. This flow works before the member qualifies for NextAuth login.

The [status route](../../app/api/onboarding/status/route.ts) recognizes existing membership coverage. The [Zwift ID route](../../app/api/onboarding/zwift-id/route.ts) checks payment coverage, validates ID format, stores `users/{discordId}`, attempts access-role synchronization and marks onboarding complete. Format validation alone does not prove ownership of a Zwift account. Completion does not guarantee all Discord role operations succeeded. Login role sync adds the 👤 member role from `system_settings/global.membership.memberRoleId`, falling back to the shared community role when that setting is empty. In Discord the club bot follows the same order with [onboarding DMs](bot-automation.md#onboarding-dms-which-message-does-a-member-get). Paid membership and the club role are separate facts there: payment is read from `memberships`/`payments`, and a mismatch for a verified member is reported as pending rather than sending them back to `/join`.

## Payment processing: when is membership granted?

The [payment page](../../app/join/payment/page.tsx) defaults to a one-time Vipps Checkout payment. Selecting **Forny automatisk med MobilePay** starts a Vipps Recurring agreement with an initial payment for the same years. A gift or existing coverage can also satisfy this step.

### Automatic renewal during onboarding

The [onboarding subscription route](../../app/api/onboarding/subscription/route.ts) uses the linked Discord identity from the onboarding cookie. It shares [creation, synchronization, error handling and cancellation](../../app/api/membership/subscriptionActions.ts) and [approval and stop controls](../../components/MembershipSubscription.tsx) with My pages. The member route uses NextAuth.

Opening the payment page syncs the agreement even without a redirect query. A pending approval can be resumed or stopped. Agreement approval alone grants no coverage. The first recorded payment carries the onboarding attribution. A matching session with current-year coverage proceeds to Zwift ID. A rider returning in a new session can continue using existing coverage. If the first payment fails, the rider can stop the agreement and try again. A missing or failed initial debit does not start a second scheduled charge.

### One-time onboarding checkout

The diagram follows the checkout reference through confirmation and the provider callback.

![Architecture diagram](generated/identity-membership-2.svg)

For mermaid.ai/live, expand the plain-text source below and use the code block’s copy button. Paste only its contents, from `---` through the final `end`; Markdown backticks are not Mermaid syntax. The final two `end` statements close the nested `alt` and `rect` blocks.

<details>
<summary>Copy Mermaid code for mermaid.ai/live</summary>

```text
---
config:
  theme: base
  themeVariables:
    primaryColor: '#eff6ff'
    primaryTextColor: '#1f2328'
    primaryBorderColor: '#1d4ed8'
    lineColor: '#1d4ed8'
    actorBkg: '#eff6ff'
    actorBorder: '#1d4ed8'
    actorLineColor: '#1d4ed8'
    signalColor: '#1d4ed8'
  sequence:
    messageFontSize: 12
    actorMargin: 20
    width: 120
    wrap: true
  themeCSS: |
    .actor-line { stroke-width: 0.5px !important; }
    .messageText { font-size: 12px !important; }
    :is(&) { background: #ffffff; }
    rect.actor[name="V"] { stroke: #b91c1c !important; fill: #fff1f2 !important; }
    .actor-line[name="V"] { stroke: #b91c1c !important; }
    [data-from="V"], [data-to="V"] { stroke: #b91c1c !important; }
    rect.actor[name="D"] { stroke: #b91c1c !important; fill: #fff1f2 !important; }
    .actor-line[name="D"] { stroke: #b91c1c !important; }
    [data-from="D"], [data-to="D"] { stroke: #b91c1c !important; }
---
sequenceDiagram
    participant B as 💻 Browser
    participant W as 🌐 Website onboarding API
    participant V as 🔵 Vipps Checkout
    participant F as 🔥 Firestore
    participant D as 🎮 Discord REST
    rect rgb(255, 255, 255)
        B->>W: Create checkout using onboarding cookie
        W->>F: Store payments/checkout_reference and session link
        W->>V: Create checkout session
        Note over W,B: Checkout URL
        B->>V: Complete payment
        V->>W: Callback with reference
        B->>W: Confirm using session and reference
        Note over W,V: Either trigger can enter the payment processor
        W->>V: Read checkout state and capture if authorized
        alt Success reported by fetched session or captured amount
            W->>F: Payment succeeded, membership coverage, default Coach profile
            W->>D: Attempt club and eligible login roles
            W->>F: Role-sync outcome and payment step
        else Pending or failed
            Note over W,B: Pending or failed result on confirmation
        end
    end
```

</details>

Sources: [create](../../app/api/onboarding/payment/create/route.ts), [confirm](../../app/api/onboarding/payment/confirm/route.ts), [callback](../../app/api/onboarding/payment/callback/route.ts), [processor](../../app/api/onboarding/_lib/payment.ts), [Vipps client](../../app/api/membership/vippsClient.ts). The callback acknowledges invalid authorization without processing. Confirmation verifies the local record belongs to the onboarding session. These writes and Discord calls are sequential side effects, not a distributed transaction or an exactly-once guarantee.

Onboarding, one-time renewal and subscription signup use the same [server validation](../../app/api/membership/validateMembershipPayment.ts). The server checks the configured amount limits and derives the [membership offer](../../app/lib/membershipOffer.ts) from successful payments for the authenticated Discord ID. Admins set `membership.renewalDate` on `system_settings/global` as a recurring MM-DD date. On first read, [membership settings](../../app/api/membership/membershipSettings.ts) initialize a missing date to 1 October in a Firestore transaction. A saved date always takes precedence. The date must exist every year. Old `paymentOptions` settings are ignored. The public settings API still returns a computed signup period for the Discord bot. The site and [renewal reminders](../../apps/bot/services/membershipRenewal.js) use the same [UTC cutoff rule](../../packages/shared/membershipWindow.js). The bot caches the available years for up to ten minutes, expiring at UTC midnight at the latest.

The website and server use UTC for the annual cutoff and the start of the new membership year. Before the cutoff, a payment covers the current year. From 00:00 UTC on the cutoff through 31 December it covers the current and next years in one purchase. Already covered years drop out. Members already covered this year can authorize automatic renewal without any initial charge, including during early renewal. They can still pay for next year separately by choosing a one-time payment before they subscribe. The first automatic charge covers the year after their existing coverage. The website sends `expectedYears` and, for subscriptions, `expectedRenewalYear` to confirm what the member saw. If the years change before checkout creation, the server returns HTTP 409 and the form refreshes for review. Existing checkouts keep their saved coverage. Scheduled subscription charges keep their own due dates. Concurrent checkouts can still race because this check does not reserve years.

Existing members have a separate [membership checkout family](../../app/api/membership/vipps-checkout/). Its confirmation checks the signed-in user against the payment. Its callback ignores requests without the callback token and unknown references, and reads the payment result from Vipps rather than the callback body. The sales unit uses reserve capture, so both confirmation and callback capture a payment that is only reserved. Membership is granted on `PaymentSuccessful` even if that capture fails; a failed capture is reported and settled by hand in the Vipps portal. See [security limitations](security.md#existing-boundaries-and-limitations).

Members can also choose **automatic yearly renewal** through the Vipps Recurring API ([module](../../app/lib/membershipSubscription.ts), [member route](../../app/api/membership/subscription/route.ts)). One `membership_subscriptions` document per member holds the agreement. Vipps never charges by itself: a sync creates each year's charge in December, due 1 January, captures reserved charges and writes each paid charge as an ordinary `payments` record (`recurring_<chargeId>`), so coverage, roles and the DIF report treat it like any other payment. The sync runs when the member opens their page and every half hour from the bot, which calls [the cron route](../../app/api/cron/membership-subscriptions/route.ts) with `WEEKLY_SERIES_CRON_SECRET` and posts what changed to the admin channel (`MEMBERSHIP_ADMIN_CHANNEL_ID`, default the moderators channel). Admins see subscribers on the membership admin page.

While an agreement awaits approval, the member can reopen its private MobilePay confirmation link on My pages or during onboarding. Vipps only accepts a stop request for an active agreement. A member who stops a pending signup can start a new subscription immediately. While `stopRequested` is set, the old approval can still arrive. Manual checkout and gift redemption must wait for it to settle. Both gift routes check the agreement inside the redemption transaction. The same Firestore transaction that saves the new draft retains the old ID in `supersededAgreementIds`. If a gift or checkout settles while Vipps creates a draft, the transaction adds the unused ID to this list. Without an existing subscription it creates an expired placeholder so the sync can still find the ID. The sync checks these IDs until the drafts expire or stop. If someone approves an old draft, the sync stops it without capturing its reservation or scheduling renewals.

Anyone can **buy a membership as a gift** on the public [`/gave`](../../app/gave/page.tsx) page, without logging in ([module](../../app/lib/giftMembership.ts), [routes](../../app/api/gift/)). The purchase is a Vipps Checkout payment held in `gift_memberships/{cardToken}`, not in `payments`, so the buyer is never covered. The random card token is the buyer's receipt link (`/gave/kort/<token>`), which shows a printable card with a `DZR-XXXX-XXXX` code once the payment is settled by the callback or by opening the card. The recipient types the code on step 2 of `/join` ([route](../../app/api/onboarding/gift/redeem/route.ts)) or on My pages ([route](../../app/api/membership/gift/redeem/route.ts)). Redeeming runs in a transaction: it marks the gift used and writes an ordinary `payments/gift_<cardToken>` record (`paymentProvider: 'gift'`) plus the `memberships` rollup, so coverage, roles and the DIF report treat it like any other payment. A member who already has every year of the gift is refused and the code stays usable; members with automatic renewal must stop it first. Admins see sold and unredeemed gifts on the membership admin page.

The [coverage reader](../../app/api/membership/coverage.ts) combines all successful payments for the member. Each payment contributes its explicit `coversYears`, falling back to the final year alone for legacy records. The same [year extraction](../../packages/shared/paymentYears.js) is used for DIF reporting and club role checks. Onboarding status and Zwift ID submission require the current UTC year in that set, regardless of earlier session flags.

Payment confirmation and the membership summary refresh `memberships` in a transaction. The document stores all distinct `coveredYears` in order. `coveredThroughYear` is the maximum, which alone cannot establish current membership. Payment confirmations preserve the years saved on the individual checkout. Admin reconciliation uses the same coverage rule for role assignment.

The [shared paid-member predicate](../../packages/shared/coach/membership.js) checks whether the current UTC year appears in `memberships.coveredYears`. A match grants access immediately. Otherwise it checks successful payments for that year using the shared year parser, since a payment may have succeeded even if the summary refresh failed. A future year alone never qualifies. Coach uses this predicate even if the user already has a verified Discord role.

## Verification and role delivery: who decides eligibility?

Purpose: distinguish a shared eligibility rule from the two mechanisms that deliver Discord roles.

![Architecture diagram](generated/identity-membership-3.svg)

<details>
<summary>Editable Mermaid source</summary>

```mermaid
---
config:
  theme: base
  themeVariables:
    edgeLabelBackground: '#ffffff'
  themeCSS: |
    .edgeLabel, .edgeLabel p { font-size: 12px !important; }
    :is(&) { background: #ffffff; }
  flowchart:
    padding: 5
    nodeSpacing: 35
    rankSpacing: 60
---
flowchart TB
    entry["⚙️ Website sync and bot<br/>member handlers"] ---|Read member facts| facts["⚙️ Discord facts and<br/>saved Zwift link"]
    settings["🔑 Verification settings<br/>and shared criteria"] ---|Policy| decision["🔑 Verification evaluation"]
    facts ---|Inputs| decision
    decision ---|Bot action| bot["🤖 Add or remove verified<br/>role"]
    decision ---|Website action| web["🌐 Eligible login-role<br/>addition"]
    paid["🔥 Paid coverage"] ---|Coverage rule| club["🌐 Club-role update"]
    web ---|Delivery failure<br/>record| queue[("🔥 role_updates")]
    club ---|Delivery failure<br/>record| queue
    classDef default fill:#eff6ff,stroke:#1d4ed8,color:#1f2328
    classDef external fill:#fff1f2,stroke:#b91c1c,color:#1f2328
    linkStyle default stroke:#1d4ed8
```

</details>

The [shared criteria](../../packages/shared/verificationCriteria.js) default to requiring a Zwift ID; optional criteria cover account age, specific roles and server boosting. `requiresActivityThreshold` is reserved and is not evaluated. [Bot verification](../../apps/bot/services/verificationService.js) serializes work per guild/member, fetches fresh Discord state, and may add **or remove** the configured verified role. Lookups that fail must not be treated as evidence of ineligibility.

The [website helper](../../app/utils/discordRoleSync.ts) assigns eligible login roles and separately updates the configured paid club role. Despite its name, `syncMemberRoleOnLogin` is called from onboarding/member-update paths; it is not the NextAuth access predicate. Failed Discord mutations can create `role_updates`, but **no consumer is present in this repository**. A `queued` result is not evidence of eventual delivery.

[Admin reconciliation](../../app/api/admin/membership/reconcile/route.ts) independently rebuilds membership coverage from succeeded payments and adds/removes the club role. It is an explicit admin operation, not a discovered periodic queue consumer. ZwiftPower pace-group roles are another independent, add-only job described under [automation](bot-automation.md#scheduler-which-work-runs-on-a-tick).

## Team roles: how does approval differ from verification?

Purpose: show the bot's self-service role approval path; paid membership and verification are separate policies.

![Architecture diagram](generated/identity-membership-4.svg)

Use the code block’s copy button below to paste this diagram into mermaid.ai/live, without Markdown backticks.

<details>
<summary>Copy Mermaid code for mermaid.ai/live</summary>

```text
---
config:
  theme: base
  themeVariables:
    primaryColor: '#eff6ff'
    primaryTextColor: '#1f2328'
    primaryBorderColor: '#1d4ed8'
    lineColor: '#1d4ed8'
    actorBkg: '#eff6ff'
    actorBorder: '#1d4ed8'
    actorLineColor: '#1d4ed8'
    signalColor: '#1d4ed8'
  sequence:
    messageFontSize: 12
    actorMargin: 20
    width: 120
    wrap: true
  themeCSS: |
    .actor-line { stroke-width: 0.5px !important; }
    .messageText { font-size: 12px !important; }
    :is(&) { background: #ffffff; }
    rect.actor[name="D"] { stroke: #b91c1c !important; fill: #fff1f2 !important; }
    .actor-line[name="D"] { stroke: #b91c1c !important; }
    [data-from="D"], [data-to="D"] { stroke: #b91c1c !important; }
---
sequenceDiagram
    participant M as 👤 Member
    participant B as 🤖 Club bot
    participant F as 🔥 Firestore
    participant A as 🥸 Captain or 🛡️ admin
    participant D as 🎮 Discord
    rect rgb(255, 255, 255)
        M->>B: Select role and confirm join
        B->>F: Read selfRoles prerequisites and approval policy
        alt Immediate role
            B->>D: Add role
        else Approval required
            B->>F: Create roleApprovals record
            B->>D: Post approval message
            A->>B: Approve or reject reaction
            B->>B: Verify approver authority and bot hierarchy
            B->>D: Add role on approval and notify member
            B->>F: Store outcome
        end
    end
```

</details>

Sources: [interaction dispatch](../../apps/bot/handlers/interactionHandler.js), [roleService](../../apps/bot/services/roleService.js), [approvalService](../../apps/bot/services/approvalService.js). The website also manages role panels and provisions roles/channels via [admin helpers](../../app/api/admin/_lib/). Captain [add](../../app/api/team/add-member/route.ts) / [remove](../../app/api/team/remove-member/route.ts) routes check both captain role and configured ownership of the selected team, then call Discord directly.
