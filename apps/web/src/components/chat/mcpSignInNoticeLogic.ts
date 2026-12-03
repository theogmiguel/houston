/** A sign-in time only covers the notices raised before it; a newer notice asks again. */
export function mcpSignInCoversNotice(
  signedInAt: string | undefined,
  noticeCreatedAt: string,
): boolean {
  if (signedInAt === undefined) return false;
  const signedAt = Date.parse(signedInAt);
  const noticeAt = Date.parse(noticeCreatedAt);
  return Number.isFinite(signedAt) && Number.isFinite(noticeAt) && signedAt >= noticeAt;
}
