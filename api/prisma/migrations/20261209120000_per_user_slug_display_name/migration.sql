-- AlterTable
ALTER TABLE "User" ADD COLUMN "displayName" TEXT;

-- DropIndex
DROP INDEX "Recipe_slug_key";

-- CreateIndex
CREATE UNIQUE INDEX "Recipe_userId_slug_key" ON "Recipe"("userId", "slug");
