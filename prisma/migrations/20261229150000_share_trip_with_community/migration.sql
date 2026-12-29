-- A trip may now have its own destination and also be shared with a community,
-- so the two are no longer exclusive. At least one is still required, and a
-- trip with only a community keeps that community as its destination, so no
-- existing row changes and no backfill is needed.
ALTER TABLE "trips" DROP CONSTRAINT "trips_destination_check";
ALTER TABLE "trips" ADD CONSTRAINT "trips_destination_check" CHECK (
  ("community_id" IS NOT NULL OR "destination_name" IS NOT NULL)
  AND ("destination_name" IS NULL OR btrim("destination_name") <> '')
);
