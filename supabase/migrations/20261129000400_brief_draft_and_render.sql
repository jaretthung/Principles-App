-- Phase 2: keep the writer's draft and the rendered brief beside the plain text.
--
--   draft     the draft exactly as the writer returned it (prose with references),
--             so a brief can be re-rendered after a formatter fix without
--             calling the model again
--   rendered  the rendered brief: per field, segments of text and code-written
--             values with their source paths (analyst/schema/README.md); it
--             carries the pack_hash of the pack it was rendered from
--   pack_hash a fingerprint of data_pack (sha256 over canonical JSON), computed
--             once when the analyst saves the pack and never recomputed: the
--             reading view shows a brief only if rendered.pack_hash equals it
--
-- text_final stays the plain-text form. The analyst writes draft, rendered,
-- text_final and validator together from one render of the stored data_pack,
-- and clears rendered, text_final and validator when data_pack changes, so
-- the three always describe the pack beside them.
--
-- Additive and nullable; the existing select grant and read policy on briefs
-- cover the new columns.

alter table briefs
    add column draft     jsonb,
    add column rendered  jsonb,
    add column pack_hash text;
