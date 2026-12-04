import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { zeroBuffer } from '../secureWipe';
import { readImageBytes, isVolatileImage, readImageHeaderSync, statImageSync } from './volatileImages';

/**
 * Computes perceptual hash of an image for change detection.
 * Uses sharp to resize to 16x16 grayscale, then computes average hash.
 */
export class ImageHashService {
    /**
     * Compute perceptual hash (pHash) of an image.
     * Resizes to 16x16 grayscale and computes a hash based on pixel values.
     * Two visually identical images will have the same or very similar hash.
     */
    async computeHash(imagePath: string): Promise<string> {
        let buffer: Buffer | undefined;
        let data: Uint8Array | undefined;
        let pixels: Uint8Array | undefined;
        try {
            buffer = await readImageBytes(imagePath);

            // Resize to 16x16 grayscale for perceptual hash
            const out = await sharp(buffer)
                .resize(16, 16, { fit: 'fill' })
                .grayscale()
                .raw()
                .toBuffer({ resolveWithObject: true });
            data = out.data;

            // Compute perceptual hash using average hash algorithm
            // Compare each pixel to the average of all pixels
            pixels = new Uint8Array(data);
            const avg = pixels.reduce((a, b) => a + b, 0) / pixels.length;

            let hash = '';
            for (const pixel of pixels) {
                hash += pixel >= avg ? '1' : '0';
            }

            // Pack the 256 '0'/'1' bits into a 32-byte buffer -> 64-hex-char hash.
            // (Previously `Buffer.from(hash,'binary').toString('hex')`, which
            // hex-encoded the ASCII '0'/'1' characters -> 512 chars, not a hash.)
            const hashBuffer = Buffer.alloc(32, 0);
            for (let i = 0; i < 256; i++) {
                if (hash[i] === '1') hashBuffer[i >> 3] |= 1 << (7 - (i & 7));
            }
            return hashBuffer.toString('hex');
        } catch (error) {
            console.error('[ImageHashService] computeHash failed:', error);
            throw new Error(`Failed to compute image hash: ${error instanceof Error ? error.message : 'Unknown error'}`);
        } finally {
            // Zero captured bytes + derived thumbnail; only a hex hash escapes.
            zeroBuffer(buffer);
            zeroBuffer(data);
            zeroBuffer(pixels);
        }
    }

    /**
     * Quick file hash using MD5 of first 8KB + file size.
     * Fast but not perceptually meaningful - used for quick dedupe checks.
     */
    async quickHash(imagePath: string): Promise<string> {
        if (isVolatileImage(imagePath)) {
            // In-memory frame: same digest (first 8 KiB + size) without any file.
            const head = Buffer.alloc(8192);
            const got = readImageHeaderSync(imagePath, 8192);
            try {
                got.copy(head);
                return crypto.createHash('md5').update(head).update(statImageSync(imagePath).size.toString()).digest('hex');
            } finally {
                head.fill(0);
                got.fill(0);
            }
        }
        try {
            const fileHandle = await fs.promises.open(imagePath, 'r');
            const firstChunk = Buffer.alloc(8192);
            let fileSize = 0;
            try {
                const stats = await fileHandle.stat();
                fileSize = stats.size;

                // Read first 8KB for quick hash
                await fileHandle.read(firstChunk, 0, 8192, 0);

                // Combine first chunk hash with file size for uniqueness.
                // Hash BEFORE wiping; buffer zeroed in `finally`.
                const hash = crypto.createHash('md5');
                hash.update(firstChunk);
                hash.update(fileSize.toString());
                return hash.digest('hex');
            } finally {
                // Always close (Windows file-locking) even on read error; zero buffer.
                await fileHandle.close().catch(() => { /* already closed */ });
                firstChunk.fill(0);
            }
        } catch (error) {
            console.error('[ImageHashService] quickHash failed:', error);
            throw new Error(`Failed to compute quick hash: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }
}