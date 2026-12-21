-- Administrators can give a destination community one cover image. Nothing
-- below uses the new enum values, so they can share this migration.
ALTER TYPE "CommunityAdminActionType" ADD VALUE 'COVER_IMAGE_SET';
ALTER TYPE "CommunityAdminActionType" ADD VALUE 'COVER_IMAGE_REMOVED';

-- AlterTable
ALTER TABLE "communities" ADD COLUMN     "cover_image_storage_key" VARCHAR(500);

ALTER TABLE "communities"
    ADD CONSTRAINT "communities_cover_image_storage_key_check"
    CHECK ("cover_image_storage_key" IS NULL OR length(btrim("cover_image_storage_key")) > 0);
