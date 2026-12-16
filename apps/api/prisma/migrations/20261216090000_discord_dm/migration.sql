CREATE TABLE "DiscordDmRecipient" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "channelId" TEXT,
    "outbid" BOOLEAN NOT NULL DEFAULT false,
    "won" BOOLEAN NOT NULL DEFAULT false,
    "outbidRevision" INTEGER NOT NULL DEFAULT 0,
    "wonRevision" INTEGER NOT NULL DEFAULT 0,
    "blockedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "DiscordDmRecipient_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DiscordDmRecipient_memberId_fkey" FOREIGN KEY ("memberId")
        REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "DiscordDmRecipient_memberId_scope_discordId_key"
    ON "DiscordDmRecipient"("memberId", "scope", "discordId");

ALTER TABLE "DiscordNotification"
    ALTER COLUMN "channelId" DROP NOT NULL,
    ADD COLUMN "dmRecipientId" TEXT,
    ADD COLUMN "dmBidId" TEXT,
    ADD COLUMN "dmWinnerRevision" INTEGER,
    ADD COLUMN "dmPreferenceRevision" INTEGER,
    ADD CONSTRAINT "DiscordNotification_dmRecipientId_fkey" FOREIGN KEY ("dmRecipientId")
        REFERENCES "DiscordDmRecipient"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "DiscordNotification_single_destination_check"
        CHECK (("channelId" IS NULL) <> ("dmRecipientId" IS NULL)),
    ADD CONSTRAINT "DiscordNotification_dm_kind_check"
        CHECK (("dmRecipientId" IS NOT NULL) = (left("kind", 3) = 'DM_'));

CREATE INDEX "DiscordNotification_dmRecipientId_kind_status_idx"
    ON "DiscordNotification"("dmRecipientId", "kind", "status");
