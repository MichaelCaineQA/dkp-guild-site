-- Начало текущего раунда торгов после «Начать заново» (#386).
-- null — лот не перезапускался: ожидание первой ставки считается от createdAt.
ALTER TABLE "Auction" ADD COLUMN "roundStartedAt" TIMESTAMP(3);
