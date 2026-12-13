import nodemailer, { type Transporter } from "nodemailer";

import { getEnv } from "@/lib/env";

/**
 * Mailer — the single place email leaves the app.
 *
 * When SMTP_* env vars are configured, mail is sent for real through
 * nodemailer (invitations, email verification, password resets).
 * When they are absent (local dev), every message is logged to the
 * server console with its URL clearly visible so auth flows can still
 * be completed — and it is never silently pretended to be sent.
 */
export interface MailMessage {
  to: string;
  subject: string;
  url?: string;
  text: string;
  /** Label for the HTML call-to-action button (default "Open link"). */
  buttonLabel?: string;
}

let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (transporter) return transporter;
  const env = getEnv();
  const port = env.SMTP_PORT ?? 587;
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure,
    ...(env.SMTP_USER
      ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" } }
      : {}),
  });
  return transporter;
}

function htmlBody(message: MailMessage): string {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const button = message.url
    ? `<p style="margin:28px 0 20px"><a href="${escape(message.url)}" style="background:#4f46e5;color:#ffffff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;display:inline-block">${escape(message.buttonLabel ?? "Open link")}</a></p>
       <p style="color:#6b7280;font-size:13px">Or paste this URL into your browser:<br><a href="${escape(message.url)}" style="color:#4f46e5">${escape(message.url)}</a></p>`
    : "";
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8f9ff;padding:32px 16px">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden">
    <div style="background:#312e81;padding:20px 28px">
      <span style="color:#ffffff;font-size:17px;font-weight:700">Unified Inbox</span>
      <span style="color:#c7d2fe;font-size:12px;display:block;margin-top:2px">Unified Omnichannel Inbox</span>
    </div>
    <div style="padding:28px;font-size:15px;line-height:1.6;color:#111827">
      <p style="margin:0">${escape(message.text)}</p>
      ${button}
    </div>
    <div style="padding:16px 28px;border-top:1px solid #eef0f4;color:#6b7280;font-size:12px">
      Unified Inbox — every customer conversation, in one place.
    </div>
  </div>
</div>`;
}

export async function sendMail(message: MailMessage): Promise<void> {
  const env = getEnv();
  if (!env.SMTP_HOST) {
    console.log(
      [
        "",
        "┌─ DEV MAIL (no SMTP configured — logged, not sent) ─────────────",
        `│ From:    ${env.MAIL_FROM}`,
        `│ To:      ${message.to}`,
        `│ Subject: ${message.subject}`,
        message.url ? `│ URL:     ${message.url}` : null,
        `│ ${message.text}`,
        "└─────────────────────────────────────────────────────────────────",
        "",
      ]
        .filter((line): line is string => line !== null)
        .join("\n"),
    );
    return;
  }
  await getTransporter().sendMail({
    from: env.MAIL_FROM,
    to: message.to,
    subject: message.subject,
    text: message.url ? `${message.text}\n\n${message.url}` : message.text,
    html: htmlBody(message),
  });
}

export async function sendVerificationEmail(to: string, url: string): Promise<void> {
  await sendMail({
    to,
    subject: "Verify your email — Unified Inbox",
    url,
    buttonLabel: "Verify my email",
    text: "Welcome to Unified Inbox. Please confirm this is your email address by opening the link below — it expires in 1 hour. Your account becomes active as soon as you verify.",
  });
}

export async function sendResetPasswordEmail(to: string, url: string): Promise<void> {
  await sendMail({
    to,
    subject: "Reset your password — Unified Inbox",
    url,
    buttonLabel: "Reset my password",
    text: "We received a request to reset the password for your Unified Inbox account. Open the link below to choose a new password — it expires in 1 hour. If you didn't request this, ignore this email and your password stays unchanged.",
  });
}

/**
 * Set-password email for an account the platform superadmin created
 * (Phase B provisioning). The link is Better Auth's reset-password
 * flow; receiving it also verifies the address (see onPasswordReset
 * in lib/auth.ts).
 */
export async function sendSetPasswordEmail(to: string, url: string, name: string): Promise<void> {
  await sendMail({
    to,
    subject: "Your Unified Inbox account is ready — set your password",
    url,
    buttonLabel: "Set my password",
    text: `Hi ${name}, Nepal Tech has created a Unified Inbox account for you. Open the link below to set your password and sign in — it expires in 7 days. If you weren't expecting this, ignore this email.`,
  });
}

export type SubscriptionLifecycleNotice =
  | "trial_ended"
  | "past_due"
  | "read_only"
  | "suspended";

/**
 * Subscription lifecycle warning (Phase D) — sent to workspace
 * OWNERs only, only when the lifecycle sweep actually transitions
 * the subscription (never on a schedule, so no spam).
 */
export async function sendSubscriptionLifecycleEmail(
  to: string,
  notice: SubscriptionLifecycleNotice,
  organizationName: string,
  graceEndsAt: Date | null,
): Promise<void> {
  const graceDate = graceEndsAt
    ? graceEndsAt.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : null;
  const copy: Record<SubscriptionLifecycleNotice, { subject: string; text: string }> = {
    trial_ended: {
      subject: "Your Unified Inbox trial has ended",
      text: `The trial for ${organizationName} has ended. Your account keeps full access during the grace period${graceDate ? ` until ${graceDate}` : ""} — contact Nepal Tech to choose a plan and keep everything running.`,
    },
    past_due: {
      subject: "Your Unified Inbox payment is overdue",
      text: `Payment for ${organizationName} is overdue. Your account keeps full access during the grace period${graceDate ? ` until ${graceDate}` : ""} — contact Nepal Tech to renew before access becomes read-only.`,
    },
    read_only: {
      subject: "Your Unified Inbox account is now read-only",
      text: `The grace period for ${organizationName} has ended, so the account is now read-only: you can read conversations and incoming messages are still captured, but sending and changes are paused. Contact Nepal Tech to restore full access.`,
    },
    suspended: {
      subject: "Your Unified Inbox account has been suspended",
      text: `The subscription for ${organizationName} has been suspended after the read-only period. Incoming messages are still captured and no data has been deleted — contact Nepal Tech to reactivate your account.`,
    },
  };
  await sendMail({ to, subject: copy[notice].subject, text: copy[notice].text });
}

export async function sendInvitationEmail(
  to: string,
  url: string,
  workspaceName: string,
): Promise<void> {
  await sendMail({
    to,
    subject: `You've been invited to ${workspaceName} — Unified Inbox`,
    url,
    buttonLabel: "Accept invitation",
    text: `You've been invited to join the workspace "${workspaceName}". Open the link below to accept your invitation. The link expires in 7 days.`,
  });
}

// ─── Billing (Phase E, manual-first) ──────────────────────────────────────

function npr(amount: number): string {
  return `Rs ${amount.toLocaleString("en-IN")}`;
}

function dateText(date: Date | null): string | null {
  return date
    ? date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
    : null;
}

/** Invoice issued (or re-sent) — to organization workspace OWNERs. */
export async function sendInvoiceEmail(
  to: string,
  input: {
    organizationName: string;
    invoiceNumber: string;
    total: number;
    dueAt: Date | null;
    url: string | null;
  },
): Promise<void> {
  const due = dateText(input.dueAt);
  await sendMail({
    to,
    subject: `Invoice ${input.invoiceNumber} — Unified Inbox`,
    url: input.url ?? undefined,
    buttonLabel: input.url ? "View invoice" : undefined,
    text: `Invoice ${input.invoiceNumber} for ${input.organizationName} totals ${npr(input.total)}${due ? `, due ${due}` : ""}. Payment is by bank transfer or cash — contact Nepal Tech for payment details, and quote the invoice number with your payment.`,
  });
}

/** Overdue invoice reminder (dunning, throttled by the lifecycle sweep). */
export async function sendInvoiceReminderEmail(
  to: string,
  input: {
    organizationName: string;
    invoiceNumber: string;
    total: number;
    dueAt: Date | null;
    url: string | null;
  },
): Promise<void> {
  const due = dateText(input.dueAt);
  await sendMail({
    to,
    subject: `Reminder: invoice ${input.invoiceNumber} is overdue — Unified Inbox`,
    url: input.url ?? undefined,
    buttonLabel: input.url ? "View invoice" : undefined,
    text: `Invoice ${input.invoiceNumber} for ${input.organizationName} (${npr(input.total)})${due ? ` was due ${due}` : " is overdue"} and is still unpaid. Please arrange payment with Nepal Tech and quote the invoice number — unpaid subscriptions move to read-only after the grace period.`,
  });
}

/** Payment received confirmation — to organization workspace OWNERs. */
export async function sendPaymentReceivedEmail(
  to: string,
  input: {
    organizationName: string;
    amount: number;
    invoiceNumber: string | null;
    periodEnd: Date | null;
  },
): Promise<void> {
  const until = dateText(input.periodEnd);
  await sendMail({
    to,
    subject: "Payment received — Unified Inbox",
    text: `Nepal Tech has recorded a payment of ${npr(input.amount)} for ${input.organizationName}${input.invoiceNumber ? ` against invoice ${input.invoiceNumber}` : ""}. Thank you.${until ? ` Your subscription now runs until ${until}.` : ""}`,
  });
}

/** New customer upgrade request — to platform superadmins. */
export async function sendBillingRequestEmail(
  to: string,
  input: {
    organizationName: string;
    requestedPlanName: string;
    billingInterval: string;
    requestedByEmail: string;
    url: string;
  },
): Promise<void> {
  await sendMail({
    to,
    subject: `Upgrade request: ${input.organizationName} → ${input.requestedPlanName}`,
    url: input.url,
    buttonLabel: "Review in admin console",
    text: `${input.organizationName} requested the ${input.requestedPlanName} plan (${input.billingInterval === "YEAR" ? "yearly" : "monthly"} billing), submitted by ${input.requestedByEmail}. Approve it in the admin console to generate their invoice.`,
  });
}

/** Upgrade request decision — to organization workspace OWNERs. */
export async function sendBillingRequestDecisionEmail(
  to: string,
  input: {
    organizationName: string;
    requestedPlanName: string;
    approved: boolean;
    invoiceNumber: string | null;
    reviewNote: string | null;
    url: string | null;
  },
): Promise<void> {
  await sendMail({
    to,
    subject: input.approved
      ? `Your ${input.requestedPlanName} upgrade is approved — Unified Inbox`
      : `About your ${input.requestedPlanName} upgrade request — Unified Inbox`,
    url: input.url ?? undefined,
    buttonLabel: input.url ? "View invoice" : undefined,
    text: input.approved
      ? `Nepal Tech approved the ${input.requestedPlanName} plan for ${input.organizationName}${input.invoiceNumber ? ` and issued invoice ${input.invoiceNumber}` : ""}. The new plan activates as soon as payment is recorded.${input.reviewNote ? ` Note: ${input.reviewNote}` : ""}`
      : `Nepal Tech could not approve the ${input.requestedPlanName} plan request for ${input.organizationName} right now.${input.reviewNote ? ` Note: ${input.reviewNote}` : ""} Contact Nepal Tech to discuss options.`,
  });
}

/** Scheduled plan change took effect (lifecycle sweep) — to OWNERs. */
export async function sendPlanChangedEmail(
  to: string,
  input: {
    organizationName: string;
    planName: string;
    invoiceNumber: string | null;
    url: string | null;
  },
): Promise<void> {
  await sendMail({
    to,
    subject: `Your plan is now ${input.planName} — Unified Inbox`,
    url: input.url ?? undefined,
    buttonLabel: input.url ? "View invoice" : undefined,
    text: `The scheduled plan change for ${input.organizationName} has taken effect: you are now on the ${input.planName} plan.${input.invoiceNumber ? ` Invoice ${input.invoiceNumber} covers the new period — please arrange payment with Nepal Tech.` : ""}`,
  });
}

/**
 * Platform-admin grant/revoke notice (admin console). Sent to the
 * affected user after the change; failure never blocks the action —
 * the caller records emailSent in the audit metadata.
 */
export async function sendPlatformAdminChangedEmail(
  to: string,
  input: { name: string; granted: boolean; adminUrl: string; grantedByName?: string },
): Promise<void> {
  if (input.granted) {
    await sendMail({
      to,
      subject: "You are now a platform admin — Unified Inbox",
      url: input.adminUrl,
      buttonLabel: "Open admin console",
      text: `Hi ${input.name}, ${input.grantedByName ? `${input.grantedByName} has` : "Nepal Tech has"} made you a platform admin for Unified Inbox. You now have full access to the admin console — every customer organization, workspace, subscription, and invoice. Sign in with this email address and open the admin console below. If you weren't expecting this, contact Nepal Tech.`,
    });
    return;
  }
  await sendMail({
    to,
    subject: "Platform admin access removed — Unified Inbox",
    text: `Hi ${input.name}, your platform admin access for Unified Inbox has been removed${input.grantedByName ? ` by ${input.grantedByName}` : ""}. You no longer have access to the admin console; your own workspace access is unaffected. If you weren't expecting this, contact Nepal Tech.`,
  });
}

/**
 * Account-deleted notice — sent to the user's address BEFORE the
 * account row is removed (the address is captured first). Plain
 * notice, no sensitive data, no links that need the account.
 */
export async function sendAccountDeletedEmail(to: string, name: string): Promise<void> {
  await sendMail({
    to,
    subject: "Your Unified Inbox account has been removed",
    text: `Hi ${name}, your Unified Inbox account (${to}) has been removed by a platform administrator. You can no longer sign in with this address. If you weren't expecting this, please contact Nepal Tech.`,
  });
}
