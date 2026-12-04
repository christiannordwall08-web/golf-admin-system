-- Chatt (docs/CHATT.md).
ALTER TYPE "NotificationType" ADD VALUE 'CHAT_DIRECT_MESSAGE';
ALTER TYPE "NotificationType" ADD VALUE 'CHAT_PINNED';

CREATE TYPE "ChatAudience" AS ENUM ('ALL', 'GOLFSHOP', 'BOLLPLOCKARE', 'ADMINS');
CREATE TYPE "ChatKind" AS ENUM ('GROUP', 'DIRECT');

CREATE TABLE "ChatChannel" (
    "id" TEXT NOT NULL,
    "kind" "ChatKind" NOT NULL,
    "name" TEXT,
    "audience" "ChatAudience",
    "userAId" TEXT,
    "userBId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageAt" TIMESTAMPTZ(3),

    CONSTRAINT "ChatChannel_pkey" PRIMARY KEY ("id"),
    -- En grupp har namn och målgrupp men inga deltagare; en direktchatt tvärtom, med deltagarna i ordning.
    CONSTRAINT "ChatChannel_shape" CHECK (
      ("kind" = 'GROUP' AND "name" IS NOT NULL AND length("name") BETWEEN 1 AND 60 AND "audience" IS NOT NULL AND "userAId" IS NULL AND "userBId" IS NULL)
      OR ("kind" = 'DIRECT' AND "name" IS NULL AND "audience" IS NULL AND "userAId" IS NOT NULL AND "userBId" IS NOT NULL AND "userAId" < "userBId")
    )
);

CREATE TABLE "ChatMessage" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ(3),
    "pinnedAt" TIMESTAMPTZ(3),
    "pinnedById" TEXT,

    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ChatMessage_body_length" CHECK (length("body") <= 2000 AND ("deletedAt" IS NOT NULL OR length(btrim("body")) >= 1)),
    CONSTRAINT "ChatMessage_deleted_empty" CHECK ("deletedAt" IS NULL OR ("body" = '' AND "pinnedAt" IS NULL)),
    CONSTRAINT "ChatMessage_pin_by" CHECK (("pinnedAt" IS NULL) = ("pinnedById" IS NULL))
);

CREATE TABLE "ChatReadState" (
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ChatReadState_pkey" PRIMARY KEY ("channelId","userId")
);

CREATE UNIQUE INDEX "ChatChannel_userAId_userBId_key" ON "ChatChannel"("userAId", "userBId");
CREATE INDEX "ChatMessage_channelId_createdAt_idx" ON "ChatMessage"("channelId", "createdAt");

ALTER TABLE "ChatChannel" ADD CONSTRAINT "ChatChannel_userAId_fkey" FOREIGN KEY ("userAId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatChannel" ADD CONSTRAINT "ChatChannel_userBId_fkey" FOREIGN KEY ("userBId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "ChatChannel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ChatReadState" ADD CONSTRAINT "ChatReadState_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "ChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatReadState" ADD CONSTRAINT "ChatReadState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tre gruppchattar finns från start. Admin kan inte ta bort dem (det finns ingen borttagning).
INSERT INTO "ChatChannel" ("id", "kind", "name", "audience") VALUES
  ('chat-alla', 'GROUP', 'Alla', 'ALL'),
  ('chat-golfshop', 'GROUP', 'Golfshop', 'GOLFSHOP'),
  ('chat-bollplockare', 'GROUP', 'Bollplockare', 'BOLLPLOCKARE'),
  ('chat-admin', 'GROUP', 'Admin', 'ADMINS');
