import { VerifyEmailNotice } from "@/features/auth/verify-email-notice";
import { safeNextPath } from "@/lib/safe-next";

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; next?: string }>;
}) {
  const { email, next } = await searchParams;
  return <VerifyEmailNotice initialEmail={email ?? null} nextPath={safeNextPath(next)} />;
}
