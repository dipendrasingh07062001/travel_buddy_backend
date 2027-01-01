-- Members can make their own communities and add photos to posts. Only new
-- columns and tables: existing communities, posts and trips stay as they are.
-- AlterTable
ALTER TABLE "communities" ADD COLUMN     "member_created" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "owner_id" UUID,
ADD COLUMN     "rules" VARCHAR(2000);

-- CreateTable
CREATE TABLE "community_post_images" (
    "id" UUID NOT NULL,
    "uploader_id" UUID NOT NULL,
    "post_id" UUID,
    "position" SMALLINT NOT NULL DEFAULT 0,
    "storage_key" VARCHAR(500) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "community_post_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "community_post_helpful" (
    "post_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "community_post_helpful_pkey" PRIMARY KEY ("post_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "community_post_images_storage_key_key" ON "community_post_images"("storage_key");

-- CreateIndex
CREATE INDEX "community_post_images_post_id_position_idx" ON "community_post_images"("post_id", "position");

-- CreateIndex
CREATE INDEX "community_post_images_uploader_id_created_at_idx" ON "community_post_images"("uploader_id", "created_at");

-- CreateIndex
CREATE INDEX "community_post_helpful_user_id_idx" ON "community_post_helpful"("user_id");

-- CreateIndex
CREATE INDEX "communities_owner_id_idx" ON "communities"("owner_id");

-- AddForeignKey
ALTER TABLE "communities" ADD CONSTRAINT "communities_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_post_images" ADD CONSTRAINT "community_post_images_uploader_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_post_images" ADD CONSTRAINT "community_post_images_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "community_posts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_post_helpful" ADD CONSTRAINT "community_post_helpful_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "community_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_post_helpful" ADD CONSTRAINT "community_post_helpful_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

