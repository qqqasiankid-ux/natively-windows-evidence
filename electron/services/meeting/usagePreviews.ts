import { readImageBytes } from '../screen/volatileImages';

/*
 * Previews of the screenshots an answer used, for the Meeting Notes Usage tab.
 *
 * The screenshots themselves do not outlive the meeting: ScreenshotHelper keeps
 * at most five per queue (older files are unlinked as new ones arrive) and
 * clearQueues() deletes the rest. So the preview is made when the usage entry is
 * logged, while the files are still there. Previews stay in memory only;
 * DatabaseManager.saveMeeting deliberately does not persist them.
 *
 * sharp is the image library ScreenshotHelper already ships on macOS and Windows.
 * It runs on the libuv pool, so this never blocks the main thread.
 */

/** Longest edge of a preview, in pixels: readable when opened, small in the DB. */
export const USAGE_PREVIEW_MAX_EDGE = 1280;
/** At most this many previews per usage entry. */
export const USAGE_PREVIEW_MAX_IMAGES = 4;
export const USAGE_PREVIEW_JPEG_QUALITY = 70;

/**
 * JPEG data URLs for the given screenshot files, in order, de-duplicated and
 * capped. A file that is already gone or cannot be decoded is skipped.
 */
export async function makeUsagePreviews(imagePaths: readonly string[] | null | undefined): Promise<string[]> {
    const paths = [...new Set((imagePaths ?? []).filter((p): p is string => typeof p === 'string' && p.length > 0))]
        .slice(0, USAGE_PREVIEW_MAX_IMAGES);
    if (paths.length === 0) return [];
    const { default: sharp } = await import('sharp');
    const previews: string[] = [];
    for (const imagePath of paths) {
        let input: Buffer | undefined;
        try {
            // Read the whole file first so its handle closes at once: on Windows an
            // open handle would make ScreenshotHelper's queue cleanup fail to unlink it.
            input = await readImageBytes(imagePath);
            const jpeg = await sharp(input)
                .rotate()
                .resize({ width: USAGE_PREVIEW_MAX_EDGE, height: USAGE_PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
                // A stitched multi-display capture has transparent gaps; JPEG has no alpha.
                .flatten({ background: '#000000' })
                .jpeg({ quality: USAGE_PREVIEW_JPEG_QUALITY })
                .toBuffer();
            try {
                previews.push(`data:image/jpeg;base64,${jpeg.toString('base64')}`);
            } finally {
                jpeg.fill(0); // don't retain pixel bytes after base64 encoding
            }
        } catch {
            // Gone (queue cleanup) or unreadable: this one simply has no preview.
        } finally {
            input?.fill(0); // don't retain source screenshot bytes, even if decoding fails
        }
    }
    return previews;
}
