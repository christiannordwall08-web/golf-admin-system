-- Personlig inloggningslapp (engångs-QR som Admin skriver ut). Enbart tillägg.
CREATE TABLE "LoginSlip" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "LoginSlip_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LoginSlip_tokenHash_key" ON "LoginSlip"("tokenHash");
CREATE INDEX "LoginSlip_userId_idx" ON "LoginSlip"("userId");

ALTER TABLE "LoginSlip" ADD CONSTRAINT "LoginSlip_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoginSlip" ADD CONSTRAINT "LoginSlip_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LoginSlip" ADD CONSTRAINT "LoginSlip_expiry_check" CHECK ("expiresAt" > "createdAt");
